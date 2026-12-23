import { isPlainObject } from '../../../core/plainObject';
import { createFullBookmarkletSettings, fullSettingsKey } from './fullSettings';
import type { PlatformStorage, SettingsFileTransport } from '../../../core/platform/port';
import type { ThroughResult } from '../../../core/types/stores';

export interface BrowserScope {
    account: string;
    challenges: Map<string, string>;
}

const settingsKey = (account: string) => `gurushots-bookmarklet:settings:${account}`;
const storePrefix = 'gurushots-bookmarklet:store:';

/** Remove only this account's bookmarklet settings and stores. The caller holds its account lease. */
export function removeBookmarkletAccountData(storage: Storage, account: string): void {
    const prefix = `${storePrefix}[${JSON.stringify(account)},`;
    const keys = [settingsKey(account), fullSettingsKey(account)];
    for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (key?.startsWith(prefix)) keys.push(key);
    }
    for (const key of keys) {
        storage.removeItem(key);
        if (storage.getItem(key) !== null) throw new Error('Could not delete bookmarklet data');
    }
}
const allowed = new Set([
    'exposure',
    'exposureTarget',
    'finalWindowExposure',
    'finalWindowExposureTarget',
    'useFinalWindowExposure',
    'finalWindowDuration',
    'lastMinuteThreshold',
    'voteOnlyInLastMinute',
    'voteBeforeFinalWindow',
    'voteBeforeFinalWindowLeadMin',
    'autoBoost',
    'autoTurbo',
    'useTurbo',
    'autoSubmit',
    'emergencySubmit',
]);
const object = isPlainObject;
const safeValues = (
    value: unknown,
    inherited: Record<string, unknown> = {},
): value is Record<string, boolean | number | null> =>
    object(value) &&
    Object.entries(value).every(
        ([key, item]) =>
            allowed.has(key) &&
            (typeof item === 'boolean' ||
                (typeof item === 'number' && Number.isFinite(item)) ||
                (item === null && (key === 'exposureTarget' || key === 'finalWindowExposureTarget'))) &&
            (!['autoBoost', 'autoTurbo', 'useTurbo', 'autoSubmit'].includes(key) || item === false) &&
            (key !== 'emergencySubmit' || item === 0) &&
            (item === null ||
                (require('../../../core/settings') as typeof import('../../../core/settings')).getValidationError(
                    key,
                    item,
                    { ...inherited, ...value },
                ) === null),
    );
type RecordData = {
    version: 1;
    defaults: Record<string, boolean | number | null>;
    overrides: Record<string, Record<string, boolean | number | null>>;
};
const off = { autoBoost: false, autoTurbo: false, useTurbo: false, autoSubmit: false, emergencySubmit: 0 };

export function createBrowserStorage(
    storage: Storage,
    scope: () => BrowserScope,
    ownsAccount?: (account: string) => boolean,
): PlatformStorage {
    const memory = new Map<string, string>();
    const failed = new Set<string>();
    const key = () => settingsKey(scope().account);
    const record = (): RecordData => {
        const raw = storage.getItem(key());
        if (raw === null) return { version: 1, defaults: off, overrides: {} };
        const value: unknown = JSON.parse(raw);
        if (
            !object(value) ||
            Object.keys(value).some((item) => !['version', 'defaults', 'overrides'].includes(item)) ||
            value.version !== 1 ||
            !safeValues(value.defaults) ||
            !object(value.overrides)
        )
            throw new Error('Invalid settings');
        const overrides: Record<string, Record<string, boolean | number | null>> = {};
        for (const [id, settings] of Object.entries(value.overrides)) {
            if (!/^[A-Za-z0-9_-]{43}$/.test(id) || !safeValues(settings, value.defaults))
                throw new Error('Invalid settings');
            overrides[id] = settings;
        }
        return { version: 1, defaults: value.defaults, overrides };
    };
    const readConfig = (): string => {
        const stored = record();
        const challenges: Record<string, { values: Record<string, boolean | number | null> }> = {};
        for (const [id, hash] of scope().challenges)
            if (stored.overrides[hash]) challenges[id] = { values: stored.overrides[hash] };
        return JSON.stringify({
            version: 2,
            app: {},
            auth: { token: '', apiHeaders: {}, lastUsername: '' },
            defaults: { ...off, ...stored.defaults },
            profiles: {},
            seededProfiles: [],
            scenarios: {},
            rules: [],
            challenges,
        });
    };
    const writeConfig = (data: string): void => {
        const input: unknown = JSON.parse(data);
        if (
            !object(input) ||
            !safeValues(input.defaults) ||
            !object(input.challenges) ||
            !object(input.auth) ||
            input.auth.token !== '' ||
            input.auth.lastUsername !== '' ||
            !object(input.auth.apiHeaders) ||
            Object.keys(input.auth.apiHeaders).length ||
            !object(input.profiles) ||
            Object.keys(input.profiles).length ||
            !object(input.scenarios) ||
            Object.keys(input.scenarios).length ||
            !Array.isArray(input.rules) ||
            input.rules.length ||
            input.photoPools !== undefined
        )
            throw new Error('Unsupported settings');
        const defaults = input.defaults;
        const existing = record();
        const overrides = { ...existing.overrides };
        for (const hash of scope().challenges.values()) delete overrides[hash];
        for (const [id, challenge] of Object.entries(input.challenges)) {
            const hash = scope().challenges.get(id);
            if (
                !hash ||
                !object(challenge) ||
                Object.keys(challenge).some((field) => field !== 'values') ||
                !safeValues(challenge.values, defaults)
            )
                throw new Error('Unsupported settings');
            overrides[hash] = challenge.values;
        }
        if (Object.values(overrides).some((values) => !safeValues(values, defaults)))
            throw new Error('Unsupported settings');
        storage.setItem(key(), JSON.stringify({ version: 1, defaults: input.defaults, overrides }));
    };
    const settingsFile = (name: string): SettingsFileTransport => {
        const config = name === 'gurushots-config';
        if (config && ownsAccount)
            return createFullBookmarkletSettings(storage, scope, ownsAccount, () => ({
                raw: readConfig(),
                overrides: record().overrides,
            }));
        const read = () => (config ? readConfig() : null);
        return {
            readRaw: read,
            write: (data) => {
                try {
                    if (!config) return { ok: false };
                    writeConfig(data);
                    return { ok: true };
                } catch {
                    return { ok: false };
                }
            },
            writeIfAbsent: () => {
                try {
                    const current = read();
                    return current === null ? { outcome: 'failed' } : { outcome: 'exists', current };
                } catch {
                    return { outcome: 'failed' };
                }
            },
            location: () => 'browser storage',
            isLoaded: () => true,
            isPersisted: () => true,
            hasQuarantined: () => false,
            quarantineRaw: () => ({ ok: false, error: 'Invalid settings' }),
            hydrate: async () => {},
            flush: async () => {},
            discard: async () => {},
        };
    };
    return {
        lockPolicy: 'none',
        loaded: (name) => !failed.has(JSON.stringify([scope().account, name])),
        settingsFile: (ref) => settingsFile(ref.prefKey),
        jsonStore: (ref) => {
            if (ownsAccount) {
                const storeKey = (account: string) => `${storePrefix}${JSON.stringify([account, ref.prefKey])}`;
                const statusKey = (account: string) => JSON.stringify([account, ref.prefKey]);
                const read = () => {
                    const account = scope().account;
                    try {
                        if (!ownsAccount(account) || scope().account !== account)
                            throw new Error('Account ownership required');
                        const value = storage.getItem(storeKey(account));
                        if (!ownsAccount(account) || scope().account !== account)
                            throw new Error('Account ownership required');
                        failed.delete(statusKey(account));
                        return value;
                    } catch (error) {
                        failed.add(statusKey(account));
                        throw error;
                    }
                };
                const update = (fn: (value: string | null) => string | null): ThroughResult => {
                    const account = scope().account;
                    try {
                        if (!ownsAccount(account)) return 'failed';
                        const next = fn(read());
                        if (next === null) return 'aborted';
                        if (scope().account !== account || !ownsAccount(account)) return 'failed';
                        storage.setItem(storeKey(account), next);
                        failed.delete(statusKey(account));
                        return 'saved';
                    } catch {
                        failed.add(statusKey(account));
                        return 'failed';
                    }
                };
                return {
                    readRaw: read,
                    writeRaw: (value) => {
                        if (update(() => value) !== 'saved') throw new Error('Browser store write failed');
                    },
                    hydrate: async () => {},
                    reread: async () => {
                        try {
                            read();
                            return true;
                        } catch {
                            return false;
                        }
                    },
                    updateNow: update,
                    updateThrough: async (fn) => update(fn),
                    peekStored: async () => read(),
                    flush: async () => {},
                    discard: () => {},
                };
            }
            const name = () => `${scope().account}:${ref.prefKey}`;
            const read = () => memory.get(name()) ?? null;
            const update = (fn: (value: string | null) => string | null): ThroughResult => {
                const next = fn(read());
                if (next === null) return 'aborted';
                memory.set(name(), next);
                return 'saved';
            };
            return {
                readRaw: read,
                writeRaw: (value) => {
                    memory.set(name(), value);
                },
                hydrate: async () => {},
                reread: async () => true,
                updateNow: update,
                updateThrough: async (fn) => update(fn),
                peekStored: async () => read(),
                flush: async () => {},
                discard: () => {
                    memory.delete(name());
                },
            };
        },
    };
}
