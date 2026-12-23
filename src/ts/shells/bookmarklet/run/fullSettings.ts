import { isPlainObject as object } from '../../../core/plainObject';
import type { SettingsFileTransport } from '../../../core/platform/port';
import type { BrowserScope } from './storage';

export const fullSettingsKey = (account: string) => `gurushots-bookmarklet:full-settings:${account}`;

export function createFullBookmarkletSettings(
    storage: Storage,
    scope: () => BrowserScope,
    ownsAccount: (account: string) => boolean,
    readInitial: () => { raw: string; overrides: Record<string, Record<string, boolean | number | null>> },
): SettingsFileTransport {
    const auth = { token: '', apiHeaders: {}, lastUsername: '' };
    const requireOwner = (account: string) => {
        if (!ownsAccount(account) || scope().account !== account) throw new Error('Account ownership required');
    };
    const validValues = (value: unknown, inherited: Record<string, unknown> = {}) => {
        if (!object(value)) return false;
        const { getValidationError } = require('../../../core/settings') as typeof import('../../../core/settings');
        return Object.entries(value).every(
            ([key, item]) =>
                (item === null && (key === 'exposureTarget' || key === 'finalWindowExposureTarget')) ||
                getValidationError(key, item, { ...inherited, ...value }) === null,
        );
    };
    const validConfig = (value: unknown): value is Record<string, unknown> =>
        object(value) &&
        value.version === 2 &&
        object(value.app) &&
        validValues(value.defaults) &&
        object(value.profiles) &&
        Array.isArray(value.seededProfiles) &&
        object(value.scenarios) &&
        Array.isArray(value.rules) &&
        !Object.hasOwn(value, 'auth') &&
        !Object.hasOwn(value, 'challenges');
    const validChallenge = (value: unknown, defaults: Record<string, unknown>) =>
        object(value) && (!Object.hasOwn(value, 'values') || validValues(value.values, defaults));
    const load = () => {
        const account = scope().account;
        requireOwner(account);
        let raw = storage.getItem(fullSettingsKey(account));
        if (raw === null) {
            requireOwner(account);
            const { raw: initialRaw, overrides } = readInitial();
            const initial: unknown = JSON.parse(initialRaw);
            if (!object(initial)) throw new Error('Invalid settings');
            const config = { ...initial };
            delete config.auth;
            delete config.challenges;
            const challenges = Object.fromEntries(
                Object.entries(overrides).map(([hash, values]) => [hash, { values }]),
            );
            raw = JSON.stringify({ version: 2, config, challenges });
            requireOwner(account);
            storage.setItem(fullSettingsKey(account), raw);
        }
        const value: unknown = JSON.parse(raw);
        if (
            !object(value) ||
            Object.keys(value).some((item) => !['version', 'config', 'challenges'].includes(item)) ||
            value.version !== 2 ||
            !validConfig(value.config) ||
            !object(value.config.defaults) ||
            !object(value.challenges)
        )
            throw new Error('Invalid settings');
        const defaults = value.config.defaults;
        if (
            Object.entries(value.challenges).some(
                ([hash, challenge]) => !/^[A-Za-z0-9_-]{43}$/.test(hash) || !validChallenge(challenge, defaults),
            )
        )
            throw new Error('Invalid settings');
        requireOwner(account);
        return { account, config: value.config, challenges: value.challenges };
    };
    const read = () => {
        const stored = load();
        const challenges: Record<string, unknown> = {};
        for (const [id, hash] of scope().challenges)
            if (Object.hasOwn(stored.challenges, hash)) challenges[id] = stored.challenges[hash];
        return JSON.stringify({ ...stored.config, auth, challenges });
    };
    const write = (data: string) => {
        const account = scope().account;
        requireOwner(account);
        const input: unknown = JSON.parse(data);
        if (!object(input) || !object(input.auth) || !object(input.challenges)) throw new Error('Invalid settings');
        if (
            input.auth.token !== '' ||
            input.auth.lastUsername !== '' ||
            !object(input.auth.apiHeaders) ||
            Object.keys(input.auth.apiHeaders).length !== 0 ||
            Object.keys(input.auth).some((item) => !['token', 'lastUsername', 'apiHeaders'].includes(item))
        )
            throw new Error('Invalid settings');
        const inputChallenges = input.challenges;
        const config = { ...input };
        delete config.auth;
        delete config.challenges;
        if (!validConfig(config) || !object(config.defaults)) throw new Error('Invalid settings');
        const defaults = config.defaults;
        const stored = load();
        if (stored.account !== account) throw new Error('Account changed');
        const challenges = { ...stored.challenges };
        for (const hash of scope().challenges.values()) delete challenges[hash];
        for (const [id, challenge] of Object.entries(inputChallenges)) {
            const hash = scope().challenges.get(id);
            if (!hash || !/^[A-Za-z0-9_-]{43}$/.test(hash) || !validChallenge(challenge, defaults))
                throw new Error('Invalid settings');
            challenges[hash] = challenge;
        }
        if (Object.values(challenges).some((challenge) => !validChallenge(challenge, defaults)))
            throw new Error('Invalid settings');
        requireOwner(account);
        storage.setItem(fullSettingsKey(account), JSON.stringify({ version: 2, config, challenges }));
    };
    return {
        readRaw: read,
        write: (data) => {
            try {
                write(data);
                return { ok: true };
            } catch {
                return { ok: false };
            }
        },
        writeIfAbsent: () => {
            try {
                const account = scope().account;
                requireOwner(account);
                const current = read();
                requireOwner(account);
                return { outcome: 'exists', current };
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
}
