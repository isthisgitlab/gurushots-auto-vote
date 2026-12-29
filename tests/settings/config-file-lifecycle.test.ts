/**
 * The life of the configuration file: two Android contexts that share one store, a file that cannot be read or does not
 * parse, stores that are not read yet, a file that carries a key the app does not know, the old `settings.json` beside
 * it, and "Delete all local data" over the old files that can hold a sign-in. No test here touches the real user-data folder.
 */

// A partial mock of the real fs, so a read failure can be injected while every other call stays real.
jest.mock('node:fs', () => {
    const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
    return { __esModule: true, ...actual, default: actual };
});
jest.unmock('path');
jest.unmock('node:path');
jest.mock('../../src/ts/core/logger', () => {
    const cat = { info: jest.fn(), error: jest.fn(), debug: jest.fn(), success: jest.fn(), warning: jest.fn() };
    return {
        info: jest.fn(),
        warning: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
        isDevMode: jest.fn(() => false),
        isSourceCode: jest.fn(() => true),
        getAppName: jest.fn(() => 'gurushots-auto-vote-dev'),
        withCategory: jest.fn(() => cat),
    };
});
// What Preferences holds in the Android cases: the map the test points this at (the background service's store).
let mockShared = new Map<string, string>();
const mockPreferences = {
    set: jest.fn(({ key, value }: { key: string; value: string }) => {
        mockShared.set(key, value);
        return Promise.resolve();
    }),
    get: jest.fn(({ key }: { key: string }) => Promise.resolve({ value: mockShared.get(key) ?? null })),
    remove: jest.fn(({ key }: { key: string }) => {
        mockShared.delete(key);
        return Promise.resolve();
    }),
    keys: jest.fn(() => Promise.resolve({ keys: [...mockShared.keys()] })),
};
jest.mock('@capacitor/preferences', () => ({ Preferences: mockPreferences }), { virtual: true });

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type * as settingsModule from '../../src/ts/core/settings';
import type * as intentProfilesModule from '../../src/ts/core/settings/intentProfiles';
import type * as localDataModule from '../../src/ts/core/settings/localData';
import { installHeadlessStore, removeHeadlessStore } from '../helpers/headlessStore';
import {
    buildNodeTestPlatform,
    installHeadlessTestPlatform,
    installTestPlatform,
    installWebviewTestPlatform,
} from '../helpers/platform';
import { createWebviewStorage } from '../../src/ts/platforms/webview/store';
import { invalid } from '../helpers/invalid';
import { parseJsonObject } from '../helpers/parseJson';

const g = globalThis as typeof globalThis & {
    Capacitor?: { isNativePlatform: () => boolean; Plugins?: Record<string, unknown> };
};

/** The app window over Preferences, saving through the native compare-and-write. */
const loadWindow = () => {
    let mod: typeof settingsModule | undefined;
    jest.isolateModules(() => {
        const autovote =
            require('../../src/ts/shells/capacitor/NativeAutovoteBridge') as typeof import('../../src/ts/shells/capacitor/NativeAutovoteBridge');
        installWebviewTestPlatform({
            storage: createWebviewStorage((key, expected, data) => autovote.compareAndWrite(key, expected, data)),
        });
        mod = require('../../src/ts/core/settings') as typeof settingsModule;
    });
    return mod!;
};

/** The background service over the native store. */
const loadService = () => {
    let mod: typeof settingsModule | undefined;
    jest.isolateModules(() => {
        installHeadlessTestPlatform();
        mod = require('../../src/ts/core/settings') as typeof settingsModule;
    });
    return mod!;
};

/** One store for both contexts, empty unless `seed` says otherwise; both contexts are up before either reads. */
const startBoth = async (seed: Record<string, string> = {}) => {
    const store = installHeadlessStore();
    mockShared = store.keys;
    for (const [key, value] of Object.entries(seed)) store.keys.set(key, value);
    g.Capacitor = {
        isNativePlatform: () => true,
        Plugins: {
            AutoVoteBackground: {
                compareAndWrite: ({
                    key,
                    expected,
                    value,
                }: {
                    key: string;
                    expected: string | null;
                    value: string;
                }) => {
                    const current = store.keys.get(key) ?? null;
                    if (current !== expected) return Promise.resolve({ saved: false, current });
                    store.keys.set(key, value);
                    return Promise.resolve({ saved: true, current: value });
                },
            },
        },
    };
    const window = loadWindow();
    await window.initializeAsync();
    const service = loadService();
    return { store, window, service };
};

const settle = async (settings: typeof settingsModule) => {
    await settings.flushPendingWrites();
    await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => {
    delete g.Capacitor;
    removeHeadlessStore();
    mockShared = new Map();
    jest.restoreAllMocks();
});

describe('the Android app window and the background service over one store', () => {
    test.each(['service', 'window'] as const)(
        'start from an empty store and each saves a different setting, the %s first: both are kept',
        async (first) => {
            const { store, window, service } = await startBoth();
            expect(window.loadSettings()).toEqual(window.getDefaultSettings());
            expect(service.loadSettings()).toEqual(service.getDefaultSettings());
            const saveInWindow = async () => {
                expect(window.setSetting('language', 'lv')).toBe(true);
                await settle(window);
            };
            const saveInService = () => expect(service.setSetting('theme', 'dark')).toBe(true);

            if (first === 'service') {
                saveInService();
                await saveInWindow();
            } else {
                await saveInWindow();
                saveInService();
            }

            expect(parseJsonObject(store.value ?? 'null').app).toMatchObject({ theme: 'dark', language: 'lv' });
        },
    );

    test('a damaged value is set aside by the window; the service leaves it in place and saves nothing over it', async () => {
        const { store, window, service } = await startBoth({ 'gurushots-config': '{broken' });

        expect(service.loadSettings()).toEqual(service.getDefaultSettings());
        expect(service.setSetting('theme', 'light')).toBe(false);
        expect(store.value).toBe('{broken');

        expect(window.loadSettings()).toEqual(window.getDefaultSettings());
        await settle(window);

        const copies = [...store.keys].filter(([key]) => key.startsWith('gurushots-config_corrupt-'));
        expect(copies.map(([, value]) => value)).toEqual(['{broken']);
        expect(store.value).toBeNull();
        expect(window.getSettingsRecovery()?.code).toBe('settings-corrupt');
        expect(window.setSetting('theme', 'dark')).toBe(true);
        await settle(window);
        expect(service.loadSettings().app.theme).toBe('dark');
        expect(service.setSetting('language', 'lv')).toBe(true);
    });
});

describe('the Android app window alone', () => {
    /** The window over the Preferences the test seeded, not read yet. */
    const openWindow = (seed: Record<string, string> = {}) => {
        mockShared = new Map(Object.entries(seed));
        g.Capacitor = { isNativePlatform: () => true };
        return loadWindow();
    };

    test('before the stored settings are read: the defaults, no notice, no save and nothing written', async () => {
        const window = openWindow({ 'gurushots-config': JSON.stringify({ version: 2, app: { theme: 'dark' } }) });

        expect(window.loadSettings()).toEqual(window.getDefaultSettings());
        expect(window.getSettingsRecovery()).toBeNull();
        expect(window.setSetting('theme', 'light')).toBe(false);
        expect(mockPreferences.set).not.toHaveBeenCalled();

        await window.initializeAsync();
        expect(window.loadSettings().app.theme).toBe('dark');
    });

    test('a damaged value whose copy the store refuses: saves are refused until a later read sets it aside', async () => {
        const window = openWindow({ 'gurushots-config': '{broken' });
        await window.initializeAsync();
        mockPreferences.set.mockImplementationOnce(() => Promise.reject(new Error('disk full')));
        const told: string[] = [];
        window.onSettingsRecoveryChange(() => {
            told.push(window.getSettingsRecovery()?.code ?? 'none');
        });

        expect(window.loadSettings()).toEqual(window.getDefaultSettings());
        await settle(window);
        expect(window.getSettingsRecovery()).toEqual({
            code: 'settings-unreadable',
            path: 'gurushots-config',
            blocking: true,
        });
        expect(told).toEqual(['settings-unreadable']);
        expect(window.setSetting('theme', 'light')).toBe(false);
        expect(mockShared.get('gurushots-config')).toBe('{broken');

        window.loadSettings();
        await settle(window);

        expect(window.getSettingsRecovery()).toEqual({
            code: 'settings-corrupt',
            path: expect.stringContaining('gurushots-config_corrupt-'),
            blocking: false,
        });
        expect(mockShared.has('gurushots-config')).toBe(false);
        expect(window.setSetting('theme', 'light')).toBe(true);
        await settle(window);
        expect(told).toEqual(['settings-unreadable', 'settings-corrupt']);
    });

    test('a damaged value whose copy the store refuses is kept as unreadable when no window listens', async () => {
        const window = openWindow({ 'gurushots-config': '{broken' });
        await window.initializeAsync();
        mockPreferences.set.mockImplementationOnce(() => Promise.reject(new Error('disk full')));

        window.loadSettings();
        await settle(window);

        expect(window.getSettingsRecovery()?.code).toBe('settings-unreadable');
    });

    test('a title pin merged in the window is stored once its queued write lands', async () => {
        const window = openWindow();
        await window.initializeAsync();

        expect(window.mergeTitlePins({ '7': 'Macro' }, [])).toBe(true);
        await settle(window);

        expect(parseJsonObject(mockShared.get('gs_title_pins') ?? 'null')).toEqual({ '7': 'Macro' });
    });

    test('seeding the intent profiles before the settings are read stores nothing; after it, every profile', async () => {
        const window = openWindow();

        window.seedIntentProfiles();
        expect(mockPreferences.set).not.toHaveBeenCalled();
        expect(window.getSettingsRecovery()).toBeNull();

        await window.initializeAsync();
        expect(window.seedIntentProfiles()).toBe(true);
        await settle(window);

        const { INTENT_PROFILES } = require('../../src/ts/core/settings/intentProfiles') as typeof intentProfilesModule;
        expect(Object.keys(window.getChallengeProfiles()).sort()).toEqual(
            INTENT_PROFILES.map((intent) => intent.name).sort(),
        );
        expect(parseJsonObject(mockShared.get('gurushots-config') ?? 'null')).toMatchObject({ version: 2 });
    });

    test('a 1.x settings blob beside no configuration is not read, changed or moved', async () => {
        const blob = JSON.stringify({ theme: 'dark', token: 'old-token' });
        const window = openWindow({ 'gurushots-settings': blob });
        await window.initializeAsync();

        expect(window.loadSettings()).toEqual(window.getDefaultSettings());
        expect(window.setSetting('theme', 'light')).toBe(true);
        await settle(window);

        expect(mockPreferences.get.mock.calls.map(([{ key }]) => key)).not.toContain('gurushots-settings');
        expect(mockShared.get('gurushots-settings')).toBe(blob);
    });
});

describe('the configuration file on a desktop', () => {
    let userData: string;
    let file: string;

    const nodePaths = () => ({ ...buildNodeTestPlatform().paths, userData: () => userData });

    const load = (overrides: Parameters<typeof installTestPlatform>[0] = {}) => {
        let mod: typeof settingsModule | undefined;
        jest.isolateModules(() => {
            installTestPlatform({ paths: nodePaths(), ...overrides });
            mod = require('../../src/ts/core/settings') as typeof settingsModule;
        });
        return mod!;
    };

    const failReads = () => {
        const realRead = fs.readFileSync;
        return jest.spyOn(fs, 'readFileSync').mockImplementation(
            invalid<typeof fs.readFileSync>((target: fs.PathOrFileDescriptor) => {
                if (target === file) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
                return realRead(target, 'utf8');
            }),
        );
    };

    beforeEach(() => {
        userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lifecycle-'));
        file = path.join(userData, 'config.json');
    });

    afterEach(() => {
        fs.rmSync(userData, { recursive: true, force: true });
    });

    test('an unreadable file that is then removed: a save works without a restart', () => {
        fs.writeFileSync(file, JSON.stringify({ version: 2 }));
        const settings = load();
        const failing = failReads();
        expect(settings.loadSettings()).toEqual(settings.getDefaultSettings());
        expect(settings.setSetting('theme', 'light')).toBe(false);

        fs.rmSync(file);
        failing.mockRestore();

        expect(settings.setSetting('theme', 'dark')).toBe(true);
        expect(settings.getSettingsRecovery()).toBeNull();
        expect(parseJsonObject(fs.readFileSync(file, 'utf8')).app).toMatchObject({ theme: 'dark' });
    });

    test('a load with no file while the stores are not read yet answers the defaults and does not unblock saves', () => {
        let state: 'unreadable' | 'not-read' | 'ready' = 'unreadable';
        const base = buildNodeTestPlatform().storage;
        const settings = load({
            storage: {
                ...base,
                settingsFile: (ref, wiring) => {
                    const real = base.settingsFile(ref, wiring);
                    if (ref.prefKey !== 'gurushots-config') return real;
                    return {
                        ...real,
                        readRaw: () => {
                            if (state === 'unreadable') throw new Error('EIO');
                            return state === 'not-read' ? null : real.readRaw();
                        },
                        isLoaded: () => state !== 'not-read',
                    };
                },
            },
        });
        settings.loadSettings();

        state = 'not-read';
        expect(settings.loadSettings()).toEqual(settings.getDefaultSettings());
        expect(settings.getSettingsRecovery()?.code).toBe('settings-unreadable');
        expect(settings.setSetting('theme', 'light')).toBe(false);
        expect(fs.existsSync(file)).toBe(false);

        state = 'ready';
        expect(settings.setSetting('theme', 'light')).toBe(true);
        expect(settings.getSettingsRecovery()).toBeNull();
    });

    test('settings-unreadable blocks saves and leaves the file unchanged', () => {
        const text = JSON.stringify({ version: 2, auth: { token: 'keep-me' } });
        fs.writeFileSync(file, text);
        const settings = load();
        const failing = failReads();

        expect(settings.loadSettings()).toEqual(settings.getDefaultSettings());
        expect(settings.getSettingsRecovery()).toEqual({ code: 'settings-unreadable', path: file, blocking: true });
        expect(settings.setSetting('theme', 'light')).toBe(false);
        expect(settings.setSetting('token', 'planted')).toBe(false);

        failing.mockRestore();
        expect(fs.readFileSync(file, 'utf8')).toBe(text);
        expect(fs.readdirSync(userData).filter((name) => name.startsWith('config.json'))).toEqual(['config.json']);
    });

    test('settings-corrupt sets the file aside and saves work', () => {
        fs.writeFileSync(file, '{broken');
        const settings = load();

        expect(settings.loadSettings()).toEqual(settings.getDefaultSettings());

        const [copy, ...more] = fs.readdirSync(userData).filter((name) => name.startsWith('config.json.corrupt-'));
        expect(more).toEqual([]);
        expect(fs.readFileSync(path.join(userData, copy), 'utf8')).toBe('{broken');
        expect(settings.getSettingsRecovery()).toEqual({
            code: 'settings-corrupt',
            path: path.join(userData, copy),
            blocking: false,
        });
        expect(settings.setSetting('theme', 'dark')).toBe(true);
        expect(parseJsonObject(fs.readFileSync(file, 'utf8')).app).toMatchObject({ theme: 'dark' });
    });

    test('a 1.x settings.json beside no config.json: the defaults, and the file is not read, changed or moved', () => {
        const old = path.join(userData, 'settings.json');
        const text = JSON.stringify({ theme: 'dark', token: 'old-token' });
        fs.writeFileSync(old, text);
        const before = fs.statSync(old);
        const read = jest.spyOn(fs, 'readFileSync');
        const settings = load();

        expect(settings.loadSettings()).toEqual(settings.getDefaultSettings());
        expect(settings.getSettingsRecovery()).toBeNull();
        expect(settings.setSetting('theme', 'light')).toBe(true);

        expect(read.mock.calls.map(([target]) => target)).not.toContain(old);
        read.mockRestore();
        expect(fs.readFileSync(old, 'utf8')).toBe(text);
        expect(fs.statSync(old).mtimeMs).toBe(before.mtimeMs);
        expect(fs.readdirSync(userData).sort()).toEqual(['config.json', 'settings.json']);
    });

    test('a file that holds an `imported` record loads and saves, and login and logout work', () => {
        const imported = { at: '2026-01-01T00:00:00.000Z', report: { refsBlocked: [] }, acknowledged: false };
        fs.writeFileSync(file, JSON.stringify({ version: 2, imported, app: { theme: 'dark' } }));
        const settings = load();

        expect(settings.loadSettings().app.theme).toBe('dark');
        expect(settings.getSettingsRecovery()).toBeNull();
        expect(settings.getSettingsSaveDropped()).toBeNull();

        expect(settings.setSetting('token', 'signed-in')).toBe(true);
        expect(load().loadSettings().auth.token).toBe('signed-in');
        expect(settings.setSetting('token', '')).toBe(true);
        expect(load().loadSettings().auth.token).toBe('');
        expect(parseJsonObject(fs.readFileSync(file, 'utf8'))).toMatchObject({ imported, app: { theme: 'dark' } });
    });
});

describe('"Delete all local data" and the old files that can hold a sign-in', () => {
    const STAMP = '2026-01-01T00-00-00-000Z';
    const deps = { busyReason: () => null, stopScheduler: () => undefined };
    let userData: string;

    beforeEach(() => {
        userData = fs.mkdtempSync(path.join(os.tmpdir(), 'gs-lifecycle-wipe-'));
    });

    afterEach(() => {
        fs.rmSync(userData, { recursive: true, force: true });
    });

    test('desktop: the files and their set-aside copies are removed', async () => {
        const names = [
            'settings.json',
            'settings.json.original',
            'v2-import.json',
            `settings.json.corrupt-${STAMP}`,
            `settings.json.unimportable-${STAMP}`,
            `v2-import.json.corrupt-${STAMP}`,
        ];
        for (const name of names) fs.writeFileSync(path.join(userData, name), '{"token":"secret"}');
        let localData!: typeof localDataModule;
        jest.isolateModules(() => {
            const paths = buildNodeTestPlatform().paths;
            installTestPlatform({
                paths: { ...paths, userData: () => userData, getUserDataDir: () => path.join(userData, 'cli') },
            });
            localData = require('../../src/ts/core/settings/localData') as typeof localDataModule;
        });

        expect((await localData.wipeLocalData(deps)).success).toBe(true);

        expect(fs.readdirSync(userData)).toEqual([]);
    });

    test('Android: the keys and their set-aside copies are removed', async () => {
        g.Capacitor = { isNativePlatform: () => true, Plugins: {} };
        mockShared = new Map(
            [
                'gurushots-settings',
                'gurushots-settings_original',
                'gs_v2_import',
                `gurushots-settings_corrupt-${STAMP}`,
                `gurushots-settings_unimportable-${STAMP}`,
                `gs_v2_import_corrupt-${STAMP}`,
            ].map((key) => [key, '{"token":"secret"}']),
        );
        let localData!: typeof localDataModule;
        jest.isolateModules(() => {
            installWebviewTestPlatform();
            localData = require('../../src/ts/core/settings/localData') as typeof localDataModule;
        });

        expect((await localData.wipeLocalData(deps)).success).toBe(true);

        expect([...mockShared.keys()]).toEqual([]);
    });
});
