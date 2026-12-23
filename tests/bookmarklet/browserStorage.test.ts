import { createBrowserStorage, removeBookmarkletAccountData } from '../../src/ts/shells/bookmarklet/run/storage';
import { createFullBookmarkletSettings } from '../../src/ts/shells/bookmarklet/run/fullSettings';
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
const fullConfig = z.looseObject({
    defaults: values,
    auth: z.object({ token: z.string(), lastUsername: z.string(), apiHeaders: z.record(z.string(), z.string()) }),
    challenges: z.record(z.string(), z.looseObject({ values })),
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

test('durable stores persist across instances and isolate opaque account scopes', async () => {
    const { storage: local } = fixture();
    let account = hash;
    const scope = () => ({ account, challenges: new Map<string, string>() });
    const first = createBrowserStorage(local, scope, () => true).jsonStore(ref, { strict: true, shared: true });
    expect(first.updateNow(() => 'first')).toBe('saved');
    account = challengeHash;
    expect(first.readRaw()).toBeNull();
    first.writeRaw('second');
    account = hash;
    const second = createBrowserStorage(local, scope, () => true).jsonStore(ref, { strict: true, shared: true });
    await second.hydrate?.();
    expect(await second.peekStored()).toBe('first');
    second.discard();
    expect(second.readRaw()).toBe('first');
    expect(await second.reread()).toBe(true);
});

test('durable stores refuse writes without ownership or with inaccessible storage', async () => {
    const { storage: local } = fixture();
    let owned = false;
    const scope = () => ({ account: hash, challenges: new Map<string, string>() });
    const browser = createBrowserStorage(local, scope, () => owned);
    const store = browser.jsonStore(ref, { strict: true, shared: true });
    expect(store.updateNow(() => 'unsafe')).toBe('failed');
    expect(() => store.writeRaw('unsafe')).toThrow();
    owned = true;
    expect(store.updateNow(() => null)).toBe('aborted');
    expect(store.updateNow(() => 'saved')).toBe('saved');
    expect(
        store.updateNow(() => {
            owned = false;
            return 'unsafe';
        }),
    ).toBe('failed');
    expect(() => store.readRaw()).toThrow('Account ownership required');
    expect(await store.reread()).toBe(false);
    await expect(store.peekStored()).rejects.toThrow('Account ownership required');
    expect(browser.loaded(ref.prefKey)).toBe(false);
    owned = true;
    expect(store.readRaw()).toBe('saved');
    expect(browser.loaded(ref.prefKey)).toBe(true);
    const denied: Storage = {
        ...local,
        getItem: () => {
            throw new Error('denied');
        },
    };
    const inaccessible = createBrowserStorage(denied, scope, () => true);
    const broken = inaccessible.jsonStore(ref, { strict: true, shared: true });
    expect(await broken.reread()).toBe(false);
    expect(inaccessible.loaded(ref.prefKey)).toBe(false);
    expect(broken.updateNow(() => 'unsafe')).toBe('failed');
    await expect(broken.peekStored()).rejects.toThrow('denied');
    const unwritable: Storage = {
        ...local,
        setItem: () => {
            throw new Error('denied');
        },
    };
    const cannotWrite = createBrowserStorage(unwritable, scope, () => true).jsonStore(ref, {
        strict: true,
        shared: true,
    });
    expect(await cannotWrite.updateThrough(() => 'unsafe')).toBe('failed');
    expect(local.getItem(`gurushots-bookmarklet:store:${JSON.stringify([hash, ref.prefKey])}`)).toBe('saved');
});

test('full settings initialize from exposure settings and preserve all settings across reloads', () => {
    const { storage: local, transport: old, data } = fixture();
    const legacy = readConfig(old.readRaw());
    legacy.defaults.exposure = 60;
    legacy.defaults.exposureTarget = null;
    legacy.challenges['private-challenge'] = { values: { exposure: 40 } };
    expect(old.write(JSON.stringify(legacy))).toEqual({ ok: true });
    let owned = false;
    const scope = () => ({ account: hash, challenges: new Map([['private-challenge', challengeHash]]) });
    const full = createBrowserStorage(local, scope, () => owned).settingsFile(ref, wiring);
    expect(() => full.readRaw()).toThrow('Account ownership required');
    owned = true;
    const initial = full.readRaw();
    expect(initial).not.toBeNull();
    if (initial === null) throw new Error('Missing settings');
    const input = fullConfig.parse(JSON.parse(initial));
    expect(input.defaults.exposure).toBe(60);
    expect(input.defaults.exposureTarget).toBeNull();
    expect(input.challenges['private-challenge'].values.exposure).toBe(40);
    input.app = { language: 'lv' };
    input.profiles = { portrait: { exposure: 50 } };
    input.rules = [{ title: 'portrait' }];
    input.scenarios = { example: { phases: [] } };
    input.challenges['private-challenge'].pins = { boost: 'photo' };
    expect(full.write(JSON.stringify(input))).toEqual({ ok: true });
    const reloaded = createBrowserStorage(local, scope, () => true)
        .settingsFile(ref, wiring)
        .readRaw();
    expect(JSON.parse(reloaded ?? '{}')).toEqual(input);
    expect(readConfig(old.readRaw()).defaults.exposure).toBe(60);
    expect([...data.values()].join(' ')).not.toContain('private-challenge');
    expect([...data.values()].join(' ')).not.toContain('apiHeaders');
});

test('full settings reject credentials, invalid schema values and writes without ownership', () => {
    const { storage: local, data } = fixture();
    let owned = true;
    const scope = () => ({ account: hash, challenges: new Map([['private-challenge', challengeHash]]) });
    const full = createBrowserStorage(local, scope, () => owned).settingsFile(ref, wiring);
    const raw = full.readRaw();
    if (raw === null) throw new Error('Missing settings');
    const input = fullConfig.parse(JSON.parse(raw));
    const before = [...data.values()];
    input.auth.token = 'secret';
    expect(full.write(JSON.stringify(input))).toEqual({ ok: false });
    input.auth.token = '';
    input.defaults.exposure = 200;
    expect(full.write(JSON.stringify(input))).toEqual({ ok: false });
    input.defaults.exposure = 50;
    owned = false;
    expect(full.write(JSON.stringify(input))).toEqual({ ok: false });
    expect(full.writeIfAbsent('{}')).toEqual({ outcome: 'failed' });
    expect(() => full.readRaw()).toThrow('Account ownership required');
    expect([...data.values()]).toEqual(before);
});

test('full settings preserve inactive challenge records and reject malformed stored data', () => {
    const { storage: local, data } = fixture();
    const otherHash = 'c'.repeat(43);
    data.set(
        `gurushots-bookmarklet:settings:${hash}`,
        JSON.stringify({ version: 1, defaults: {}, overrides: { [otherHash]: { exposure: 30 } } }),
    );
    const scope = () => ({ account: hash, challenges: new Map([['private-challenge', challengeHash]]) });
    const full = createBrowserStorage(local, scope, () => true).settingsFile(ref, wiring);
    const raw = full.readRaw();
    expect(raw).not.toBeNull();
    expect(full.write(raw ?? '')).toEqual({ ok: true });
    const key = `gurushots-bookmarklet:full-settings:${hash}`;
    expect(data.get(key)).toContain(otherHash);
    data.set(key, '{');
    expect(() => full.readRaw()).toThrow();
    expect(full.write(raw ?? '')).toEqual({ ok: false });
    expect(data.get(key)).toBe('{');
});

test('full settings refuse to replace a valid record with invalid account or challenge data', async () => {
    const { storage: local, data } = fixture();
    const scope = () => ({ account: hash, challenges: new Map([['private-challenge', challengeHash]]) });
    const full = createBrowserStorage(local, scope, () => true).settingsFile(ref, wiring);
    const raw = full.readRaw();
    const dataKey = `gurushots-bookmarklet:full-settings:${hash}`;
    const before = data.get(dataKey);
    if (raw === null || before === undefined) throw new Error('Missing fixture settings');
    const input = fullConfig.parse(JSON.parse(raw));

    expect(full.write('null')).toEqual({ ok: false });
    expect(full.write(JSON.stringify({ ...input, auth: { ...input.auth, apiHeaders: { Fixture: 'value' } } }))).toEqual(
        {
            ok: false,
        },
    );
    expect(full.write(JSON.stringify({ ...input, challenges: { missing: { values: {} } } }))).toEqual({ ok: false });
    expect(full.write(JSON.stringify({ ...input, challenges: { 'private-challenge': { values: null } } }))).toEqual({
        ok: false,
    });
    expect(data.get(dataKey)).toBe(before);
    expect(full.writeIfAbsent('{}')).toEqual({ outcome: 'exists', current: raw });
    expect(full.location()).toBe('browser storage');
    expect(full.hasQuarantined()).toBe(false);
    expect(full.quarantineRaw(raw)).toEqual({ ok: false, error: 'Invalid settings' });
    await full.hydrate();
    await full.flush();
    await full.discard();
    expect(full.readRaw()).toBe(raw);
});

test.each([{ version: 3 }, { challenges: { 'invalid-scope': { values: {} } } }])(
    'full settings refuse a damaged envelope %# without changing it',
    (changes) => {
        const { storage: local, data } = fixture();
        const scope = () => ({ account: hash, challenges: new Map<string, string>() });
        const full = createBrowserStorage(local, scope, () => true).settingsFile(ref, wiring);
        const raw = full.readRaw();
        const key = `gurushots-bookmarklet:full-settings:${hash}`;
        const record = z.record(z.string(), z.unknown()).parse(JSON.parse(data.get(key) ?? '{}'));
        const damaged = JSON.stringify({ ...record, ...changes });
        data.set(key, damaged);
        expect(() => full.readRaw()).toThrow('Invalid settings');
        expect(full.write(raw ?? '')).toEqual({ ok: false });
        expect(data.get(key)).toBe(damaged);
    },
);

test('full settings refuse to invalidate an inactive challenge override', () => {
    const { storage: local, data } = fixture();
    const key = `gurushots-bookmarklet:settings:${hash}`;
    data.set(
        key,
        JSON.stringify({
            version: 1,
            defaults: { exposure: 40 },
            overrides: { [challengeHash]: { exposureTarget: 50 } },
        }),
    );
    const scope = () => ({ account: hash, challenges: new Map<string, string>() });
    const full = createBrowserStorage(local, scope, () => true).settingsFile(ref, wiring);
    const raw = full.readRaw();
    const input = fullConfig.parse(JSON.parse(raw ?? '{}'));
    input.defaults.exposure = 60;
    expect(full.write(JSON.stringify(input))).toEqual({ ok: false });
    expect(full.readRaw()).toBe(raw);
});

test('full settings are isolated by account and initialization refuses unavailable storage', () => {
    const { storage: local } = fixture();
    let account = hash;
    const scope = () => ({ account, challenges: new Map<string, string>() });
    const full = createBrowserStorage(local, scope, () => true).settingsFile(ref, wiring);
    const first = fullConfig.parse(JSON.parse(full.readRaw() ?? '{}'));
    first.defaults.exposure = 70;
    expect(full.write(JSON.stringify(first))).toEqual({ ok: true });
    account = challengeHash;
    const second = fullConfig.parse(JSON.parse(full.readRaw() ?? '{}'));
    expect(second.defaults.exposure).toBeUndefined();
    account = hash;
    expect(fullConfig.parse(JSON.parse(full.readRaw() ?? '{}')).defaults.exposure).toBe(70);
    const unavailable: Storage = {
        ...local,
        setItem: () => {
            throw new Error('denied');
        },
    };
    account = 'd'.repeat(43);
    const denied = createBrowserStorage(unavailable, scope, () => true).settingsFile(ref, wiring);
    expect(() => denied.readRaw()).toThrow('denied');
    expect(denied.writeIfAbsent('{}')).toEqual({ outcome: 'failed' });
});

test('full settings preserve both null target sentinels', () => {
    const { storage } = fixture();
    const scope = () => ({ account: hash, challenges: new Map<string, string>() });
    const full = createBrowserStorage(storage, scope, () => true).settingsFile(ref, wiring);
    const input = fullConfig.parse(JSON.parse(full.readRaw() ?? '{}'));
    input.defaults.finalWindowExposureTarget = null;
    expect(full.write(JSON.stringify(input))).toEqual({ ok: true });
    expect(fullConfig.parse(JSON.parse(full.readRaw() ?? '{}')).defaults.finalWindowExposureTarget).toBeNull();
});

test('full settings reject a non-object initialization payload', () => {
    const { storage } = fixture();
    const full = createFullBookmarkletSettings(
        storage,
        () => ({ account: hash, challenges: new Map() }),
        () => true,
        () => ({ raw: 'null', overrides: {} }),
    );
    expect(() => full.readRaw()).toThrow('Invalid settings');
});

test('full settings reject a change of account before the stored record is loaded', () => {
    const { storage } = fixture();
    let account = hash;
    let calls = 0;
    let switching = false;
    const scope = () => {
        if (switching && ++calls === 3) account = challengeHash;
        return { account, challenges: new Map<string, string>() };
    };
    const full = createBrowserStorage(storage, scope, () => true).settingsFile(ref, wiring);
    const raw = full.readRaw();
    account = challengeHash;
    full.readRaw();
    account = hash;
    switching = true;
    expect(full.write(raw ?? '')).toEqual({ ok: false });
});

test('durable reads fail when ownership ends during the storage read', () => {
    const { storage } = fixture();
    let owned = true;
    const local: Storage = {
        ...storage,
        getItem: (key) => {
            owned = false;
            return storage.getItem(key);
        },
    };
    const store = createBrowserStorage(
        local,
        () => ({ account: hash, challenges: new Map() }),
        () => owned,
    ).jsonStore(ref, { strict: true, shared: true });
    expect(() => store.readRaw()).toThrow('Account ownership required');
});

test('account data deletion reports storage that refuses removal', () => {
    const { storage } = fixture();
    storage.setItem(`gurushots-bookmarklet:settings:${hash}`, 'fixture');
    const local: Storage = { ...storage, removeItem: () => {} };
    expect(() => removeBookmarkletAccountData(local, hash)).toThrow('Could not delete bookmarklet data');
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
