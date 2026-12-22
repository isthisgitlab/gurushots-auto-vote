import { createBrowserStorage } from '../../src/ts/shells/bookmarklet/run/storage';
import { z } from 'zod';

const ref = { prefKey: 'gurushots-config', filePath: () => '', sweep: 'none' as const };
const wiring = { rebase: (_base: string | null, ours: string) => ours, dedicatedBridge: false, droppedSaves: null };
const hash = 'a'.repeat(43);
const challengeHash = 'b'.repeat(43);
const values = z.record(z.string(), z.union([z.number(), z.boolean(), z.null()]));
const config = z.looseObject({
    defaults: values,
    challenges: z.record(z.string(), z.object({ values })),
});

function readConfig(raw: string | null) {
    if (raw === null) throw new Error('Missing fixture settings');
    return config.parse(JSON.parse(raw));
}

function fixture() {
    const data = new Map<string, string>();
    const storage: Storage = {
        get length() {
            return data.size;
        },
        clear: () => data.clear(),
        getItem: (key) => data.get(key) ?? null,
        key: (index) => [...data.keys()][index] ?? null,
        removeItem: (key) => {
            data.delete(key);
        },
        setItem: (key, value) => {
            data.set(key, value);
        },
    };
    const transport = createBrowserStorage(storage, () => ({
        account: hash,
        challenges: new Map([['private-challenge', challengeHash]]),
    })).settingsFile(ref, wiring);
    return { data, storage, transport };
}

test('stores one record with opaque scopes and supported values', () => {
    const { data, transport } = fixture();
    const input = readConfig(transport.readRaw());
    input.defaults.exposure = 75;
    input.challenges['private-challenge'] = { values: { exposure: 42 } };
    expect(transport.write(JSON.stringify(input))).toEqual({ ok: true });
    expect(data.size).toBe(1);
    const stored = [...data.values()][0];
    expect(stored).not.toContain('private-challenge');
    expect(stored).toContain(challengeHash);
    const restored = readConfig(transport.readRaw());
    expect(restored.challenges['private-challenge'].values.exposure).toBe(42);
});

test('rejects malformed or unsupported settings without replacing storage', () => {
    const { data, transport } = fixture();
    data.set(`gurushots-bookmarklet:settings:${hash}`, '{');
    expect(() => transport.readRaw()).toThrow();
    expect(transport.write('{}')).toEqual({ ok: false });
    expect([...data.values()]).toEqual(['{']);
});

test('rejects schema-invalid values and preserves overrides for challenges outside the current list', () => {
    const { data, transport } = fixture();
    const key = `gurushots-bookmarklet:settings:${hash}`;
    const otherHash = 'c'.repeat(43);
    data.set(key, JSON.stringify({ version: 1, defaults: { exposure: 200 }, overrides: {} }));
    expect(() => transport.readRaw()).toThrow();
    data.set(
        key,
        JSON.stringify({ version: 1, defaults: { exposure: 50 }, overrides: { [otherHash]: { exposure: 30 } } }),
    );
    const input = readConfig(transport.readRaw());
    input.defaults.exposure = 60;
    expect(transport.write(JSON.stringify(input))).toEqual({ ok: true });
    expect(data.get(key)).toContain(otherHash);
});

test.each([
    null,
    [],
    { version: 2, defaults: {}, overrides: {} },
    { version: 1, defaults: {}, overrides: {}, extra: true },
    { version: 1, defaults: { unknown: 1 }, overrides: {} },
    { version: 1, defaults: { autoBoost: true }, overrides: {} },
    { version: 1, defaults: { emergencySubmit: 1 }, overrides: {} },
    { version: 1, defaults: { exposure: null }, overrides: {} },
    { version: 1, defaults: {}, overrides: [] },
    { version: 1, defaults: {}, overrides: { invalid: {} } },
    { version: 1, defaults: {}, overrides: { [challengeHash]: { exposure: 200 } } },
])('rejects malformed account record %# without replacing it', (record) => {
    const { data, transport } = fixture();
    const raw = JSON.stringify(record);
    const key = `gurushots-bookmarklet:settings:${hash}`;
    data.set(key, raw);
    expect(() => transport.readRaw()).toThrow();
    expect(transport.write('{}')).toEqual({ ok: false });
    expect(data.get(key)).toBe(raw);
});

test.each([0, null])('preserves target sentinel %s at default and challenge scope', (target) => {
    const { transport } = fixture();
    const input = readConfig(transport.readRaw());
    input.defaults.exposure = 60;
    input.defaults.exposureTarget = target;
    input.challenges['private-challenge'] = { values: { exposure: 40, exposureTarget: target } };
    expect(transport.write(JSON.stringify(input))).toEqual({ ok: true });
    const restored = readConfig(transport.readRaw());
    expect(restored.defaults.exposureTarget).toBe(target);
    expect(restored.challenges['private-challenge'].values).toEqual({ exposure: 40, exposureTarget: target });
});

test.each([
    { token: 'fixture', lastUsername: '', apiHeaders: {} },
    { token: '', lastUsername: 'fixture', apiHeaders: {} },
    { token: '', lastUsername: '', apiHeaders: { authorization: 'fixture' } },
])('rejects account credentials without changing stored settings', (auth) => {
    const { data, transport } = fixture();
    const input = readConfig(transport.readRaw());
    expect(transport.write(JSON.stringify({ ...input, auth }))).toEqual({ ok: false });
    expect(data.size).toBe(0);
});

test('reports inaccessible settings storage without claiming a write', () => {
    const storage: Storage = {
        length: 0,
        clear: () => {},
        getItem: () => {
            throw new Error('denied');
        },
        key: () => null,
        removeItem: () => {},
        setItem: () => {
            throw new Error('denied');
        },
    };
    const transport = createBrowserStorage(storage, () => ({ account: hash, challenges: new Map() })).settingsFile(
        ref,
        wiring,
    );
    expect(() => transport.readRaw()).toThrow('denied');
    expect(transport.write('{}')).toEqual({ ok: false });
    expect(transport.writeIfAbsent('{}')).toEqual({ outcome: 'failed' });
});

test('isolates ephemeral stores by account and supports updates and discard', async () => {
    const { storage: local } = fixture();
    let account = 'scope-a';
    const storage = createBrowserStorage(local, () => ({ account, challenges: new Map() }));
    const store = storage.jsonStore(ref, { strict: false, shared: false });
    expect(store.readRaw()).toBeNull();
    expect(store.updateNow(() => null)).toBe('aborted');
    expect(await store.updateThrough(() => 'fixture')).toBe('saved');
    account = 'scope-b';
    expect(store.readRaw()).toBeNull();
    store.writeRaw('other');
    account = 'scope-a';
    expect(await store.peekStored()).toBe('fixture');
    expect(await store.reread()).toBe(true);
    await store.hydrate();
    await store.flush();
    store.discard();
    expect(store.readRaw()).toBeNull();
});

test.each([
    { missing: { values: {} } },
    { 'private-challenge': null },
    { 'private-challenge': { values: {}, extra: true } },
    { 'private-challenge': { values: { autoBoost: true } } },
])('rejects invalid challenge entries %#', (challenges) => {
    const { transport } = fixture();
    const input = readConfig(transport.readRaw());
    expect(transport.write(JSON.stringify({ ...input, challenges }))).toEqual({ ok: false });
});

test('rejects a default that invalidates an undiscovered override', () => {
    const { data, transport } = fixture();
    const key = `gurushots-bookmarklet:settings:${hash}`;
    const raw = JSON.stringify({
        version: 1,
        defaults: { exposure: 40 },
        overrides: { ['c'.repeat(43)]: { exposureTarget: 50 } },
    });
    data.set(key, raw);
    const input = readConfig(transport.readRaw());
    input.defaults.exposure = 60;
    expect(transport.write(JSON.stringify(input))).toEqual({ ok: false });
    expect(data.get(key)).toBe(raw);
});

test('reports settings transport capabilities and refuses unsupported stores', async () => {
    const { storage, transport } = fixture();
    expect(transport.writeIfAbsent('{}').outcome).toBe('exists');
    expect(transport.location()).toBe('browser storage');
    expect(transport.isPersisted()).toBe(true);
    expect(transport.hasQuarantined()).toBe(false);
    await transport.hydrate();
    await transport.flush();
    await transport.discard();
    expect(transport.quarantineRaw('fixture')).toEqual({ ok: false, error: 'Invalid settings' });
    const browser = createBrowserStorage(storage, () => ({ account: hash, challenges: new Map() }));
    expect(browser.loaded('fixture')).toBe(true);
    const other = browser.settingsFile({ ...ref, prefKey: 'other' }, wiring);
    expect(other.readRaw()).toBeNull();
    expect(other.write('{}')).toEqual({ ok: false });
    expect(other.writeIfAbsent('{}')).toEqual({ outcome: 'failed' });
});
