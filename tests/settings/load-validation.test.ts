/**
 * loadSettings drops stored values whose type a read would misreport: an app or auth value of the wrong type goes
 * back to its default, a container of the wrong kind is replaced by an empty one, and a schema value its validation
 * rejects is removed so the schema default applies. Drives the in-memory headless-store seam so loadSettings
 * round-trips without fs.
 */

import { installHeadlessStore, removeHeadlessStore } from '../helpers/headlessStore';
import { parseJson, parseJsonObject } from '../helpers/parseJson';
import { invalid } from '../helpers/invalid';
import settings = require('../../src/ts/core/settings');
import { platform } from '../../src/ts/core/platform/port';
import type * as defaultsModule from '../../src/ts/core/settings/defaults';
import type { MemoryStore } from '../helpers/headlessStore';
const { getDefaultSettings } = require('../../src/ts/core/settings/defaults') as typeof defaultsModule;

const mockWarning = jest.fn<void, [message: string, data?: unknown]>();
jest.mock('../../src/ts/core/logger', () => ({
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    isDevMode: jest.fn(() => false),
    isSourceCode: jest.fn(() => true),
    getAppName: jest.fn(() => 'gurushots-auto-vote-dev'),
    withCategory: jest.fn(() => ({
        info: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
        success: jest.fn(),
        warning: mockWarning,
    })),
}));

let store: MemoryStore;
const seed = (blob: unknown) => {
    store.value = JSON.stringify(blob);
};
const warnings = () => mockWarning.mock.calls.map(([message]) => message);
const INVALID = 'Ignoring stored settings that are not valid (defaults apply): ';

beforeEach(() => {
    mockWarning.mockClear();
    store = installHeadlessStore();
});

afterEach(() => {
    removeHeadlessStore();
});

describe('loadSettings validation', () => {
    test('a valid file loads as stored, with no warning, and an unchanged file is not re-checked', () => {
        seed({ version: 2, app: { theme: 'dark' }, defaults: { exposure: 80 }, challenges: { c1: { values: {} } } });
        expect(settings.loadSettings().defaults.exposure).toBe(80);
        expect(settings.loadSettings().app.theme).toBe('dark');
        expect(warnings()).toEqual([]);
    });

    test('an app value of the wrong type goes back to its default', () => {
        seed({ app: { theme: 5, customTimezones: ['Europe/Riga', 3], mock: 'yes', apiTimeout: '30', language: 'lv' } });
        const loaded = settings.loadSettings().app;
        const defaults = getDefaultSettings().app;
        expect(loaded.theme).toBe(defaults.theme);
        expect(loaded.customTimezones).toEqual(defaults.customTimezones);
        expect(loaded.mock).toBe(defaults.mock);
        expect(loaded.apiTimeout).toBe(defaults.apiTimeout);
        expect(loaded.language).toBe('lv');
        expect(warnings()).toEqual([`${INVALID}app.theme, app.customTimezones, app.apiTimeout, app.mock`]);
    });

    test('an app number outside its range goes back to its default', () => {
        seed({ app: { checkFrequencyMin: 0, checkFrequencyMax: 61, apiMaxRetries: 1.5 } });
        const loaded = settings.loadSettings().app;
        expect([loaded.checkFrequencyMin, loaded.checkFrequencyMax, loaded.apiMaxRetries]).toEqual([3, 3, 3]);
    });

    test('validates vision threads at the native host limit on loads and both save paths', () => {
        const assets = platform().assets;
        assets.visionModel = { ...assets.visionModel, device: 'cpu', cpuThreadLimit: 4 };
        seed({ app: { visionThreads: 5 } });
        expect(settings.getEnvironmentInfo().visionThreadLimit).toBe(4);
        expect(settings.getSetting('visionThreads')).toBe(1);
        expect(warnings()).toEqual([`${INVALID}app.visionThreads`]);
        expect(settings.setSetting('visionThreads', 0)).toBe(true);
        expect(settings.saveAppSettings({ visionThreads: 4 })).toBe(true);
        const saved = store.value;
        for (const bad of [5, -1, 0.5, -0.5, 1.5, '2']) {
            expect(settings.setSetting('visionThreads', bad)).toBe(false);
            expect(settings.saveAppSettings({ visionThreads: invalid<number>(bad) })).toBe(false);
            expect(store.value).toBe(saved);
        }
        expect(settings.resetSetting('visionThreads')).toBe(true);
        expect(settings.getSetting('visionThreads')).toBe(1);
    });

    test.each([0, 1])('WASM can save other app settings with vision threads stored as %s', (visionThreads) => {
        seed({ app: { visionThreads } });
        expect(settings.getEnvironmentInfo().visionThreadLimit).toBeNull();
        expect(settings.saveAppSettings({ language: 'lv' })).toBe(true);
        expect(settings.loadSettings().app).toMatchObject({ language: 'lv', visionThreads });
    });

    test('an app-state flag its schema entry rejects is removed; a name that is a prototype member is dropped', () => {
        const hostile = parseJson(
            '{"__proto__":1,"constructor":2,"autovoteRunning":"yes","noticeAcknowledgedVersion":3}',
        );
        seed({ app: hostile });
        const loaded = settings.loadSettings().app;
        expect(Object.hasOwn(loaded, 'autovoteRunning')).toBe(false);
        expect(loaded.noticeAcknowledgedVersion).toBe(3);
        expect(Object.hasOwn(loaded, '__proto__')).toBe(false);
        expect(Object.hasOwn(loaded, 'constructor')).toBe(false);
        expect(warnings()[0]).toMatch(/app\.__proto__, app\.constructor, app\.autovoteRunning$/);
    });

    test('an app block that is not an object is replaced by the defaults', () => {
        seed({ app: [1, 2] });
        expect(settings.loadSettings().app).toEqual(getDefaultSettings().app);
        expect(warnings()).toEqual([`${INVALID}app`]);
    });

    test('a missing app value is filled with its default, silently', () => {
        seed({ app: { language: 'lv' } });
        expect(settings.loadSettings().app).toEqual({ ...getDefaultSettings().app, language: 'lv' });
        expect(warnings()).toEqual([]);
    });

    describe('the sign-in state is strict', () => {
        test('the token and the user name must be strings, the API headers an object of strings', () => {
            seed({
                auth: {
                    token: 7,
                    apiHeaders: { 'x-a': 'b', 'x-c': 4 },
                    lastUsername: null,
                },
            });
            const { auth } = settings.loadSettings();
            expect(auth).toEqual({ token: '', apiHeaders: {}, lastUsername: '' });
            expect(warnings()).toEqual([`${INVALID}auth.token, auth.apiHeaders, auth.lastUsername`]);
        });

        test('headers that are not an object are replaced', () => {
            seed({ auth: { token: 't', apiHeaders: ['x'] } });
            expect(settings.loadSettings().auth).toEqual({ ...getDefaultSettings().auth, token: 't' });
        });

        test('an auth block that is not an object is replaced by the empty one', () => {
            seed({ auth: 'token' });
            expect(settings.loadSettings().auth).toEqual(getDefaultSettings().auth);
            expect(warnings()).toEqual([`${INVALID}auth`]);
        });

        test('a valid auth block loads as stored', () => {
            seed({ auth: { token: 't', apiHeaders: { a: 'b' }, lastUsername: 'u' } });
            expect(settings.loadSettings().auth).toEqual({
                token: 't',
                apiHeaders: { a: 'b' },
                lastUsername: 'u',
            });
            expect(warnings()).toEqual([]);
        });

        test('a stored field the shape no longer holds loads without a notice and is gone from the next write', () => {
            // A config.json written by a build that still kept the chosen-photos account and the
            // cleared-at stamp: loading it says nothing and the fields do not come back.
            seed({
                auth: { token: 't', apiHeaders: {}, lastUsername: 'u', chosenPhotosMemberId: 'm' },
                app: { chosenPhotosClearedAt: '2026-01-01T00:00:00.000Z' },
            });
            const loaded = settings.loadSettings();
            expect(loaded.auth).toEqual({ token: 't', apiHeaders: {}, lastUsername: 'u' });
            expect(loaded.app).not.toHaveProperty('chosenPhotosClearedAt');
            expect(warnings()).toEqual([]);
            expect(settings.setSetting('theme', 'dark')).toBe(true);
            const storedNow = parseJsonObject(store.value ?? '{}');
            expect(storedNow.auth).toEqual({ token: 't', apiHeaders: {}, lastUsername: 'u' });
            expect(storedNow.app).not.toHaveProperty('chosenPhotosClearedAt');
        });
    });

    test('a container of the wrong kind is replaced by its empty one; a missing one is added silently', () => {
        seed({ defaults: ['x'], profiles: 3, scenarios: [], rules: {}, seededProfiles: 'a', challenges: null });
        const loaded = settings.loadSettings();
        expect(loaded.defaults).toEqual({});
        expect(loaded.profiles).toEqual({});
        expect(loaded.scenarios).toEqual({});
        expect(loaded.rules).toEqual([]);
        expect(loaded.seededProfiles).toEqual([]);
        expect(loaded.challenges).toEqual({});
        expect(warnings()).toEqual([`${INVALID}defaults, profiles, scenarios, challenges, seededProfiles, rules`]);

        seed({ version: 2 });
        const filled = settings.loadSettings();
        expect(filled.defaults).toEqual({});
        expect(filled.challenges).toEqual({});
        expect(filled.rules).toEqual([]);
        expect(warnings()).toHaveLength(1);
    });

    test('a version that is not 2 is read as a 2', () => {
        seed({ version: 'one' });
        expect(settings.loadSettings().version).toBe(2);
    });

    test('a missing container is added on every read of an unchanged file, not only the first', () => {
        seed({ version: 2, app: { language: 'lv' } });
        expect(settings.loadSettings().challenges).toEqual({});
        expect(settings.loadSettings().challenges).toEqual({});
        expect(settings.cleanupStaleChallengeSetting([])).toBe(true);
    });

    test('schema values their validation rejects are removed; valid and unknown keys stay', () => {
        seed({
            defaults: { exposure: 'high', autoSubmit: true, noSuchSetting: 1 },
            challenges: {
                c1: { values: { exposure: 150, autoSubmit: false } },
                c2: 7,
            },
        });
        const { defaults, challenges } = settings.loadSettings();
        expect(defaults).toEqual({ autoSubmit: true, noSuchSetting: 1 });
        expect(challenges).toEqual({ c1: { values: { autoSubmit: false } } });
        expect(settings.getGlobalDefault('exposure')).toBe(100);
        expect(warnings()).toEqual([`${INVALID}defaults.exposure, challenges.c1.values.exposure, challenges.c2`]);
    });

    test('the parts of a challenge record that are of the wrong kind are dropped', () => {
        seed({
            challenges: {
                a: { values: 'x', suppressRuleProfile: true, pins: { boost: 'e1' } },
                b: { values: { exposure: 50 }, suppressRuleProfile: false, pins: ['e1'] },
                constructor: { values: { exposure: 50 } },
            },
        });
        const { challenges } = settings.loadSettings();
        expect(challenges).toEqual({
            a: { suppressRuleProfile: true, pins: { boost: 'e1' } },
            b: { values: { exposure: 50 } },
        });
        expect(warnings()[0]).toMatch(
            /challenges\.a\.values, challenges\.b\.suppressRuleProfile, challenges\.b\.pins, challenges\.constructor$/,
        );
    });

    describe('the record of the import', () => {
        const imported = {
            at: '2026-10-15T10:00:00.000Z',
            report: { refsBlocked: ['a'] },
            acknowledged: false,
        };

        test('is kept when it has its shape', () => {
            seed({ imported });
            expect(settings.loadSettings().imported).toEqual(imported);
            expect(warnings()).toEqual([]);
        });

        test('keeps the references it lists as the user knows them, and the text an earlier build stored', () => {
            const withRefs = {
                ...imported,
                report: {
                    refsBlocked: [
                        'rules[0].profile: "Gone"',
                        { holder: { kind: 'rule', number: 2, title: 'Macro' }, refers: 'profile', name: 'Night' },
                        { holder: { kind: 'rule', number: 3 }, refers: 'scenario', name: 'Plan', invalid: true },
                        { holder: { kind: 'profile', name: 'Day' }, refers: 'scenario', name: 'Plan' },
                        { holder: { kind: 'challenge', id: '7', title: 'Sunset' }, refers: 'scenario', name: 'Plan' },
                        { holder: { kind: 'challenge', id: '8' }, refers: 'scenario', name: 'Plan' },
                    ],
                },
            };
            seed({ imported: withRefs });
            expect(settings.loadSettings().imported).toEqual(withRefs);
            expect(warnings()).toEqual([]);
        });

        test.each([
            ['a string', 'x'],
            ['no report', { ...imported, report: undefined }],
            ['report refs that are not strings or references', { ...imported, report: { refsBlocked: [1] } }],
            [
                'a reference with a holder of no known kind',
                { ...imported, report: { refsBlocked: [{ holder: { kind: 'other' }, refers: 'profile', name: 'x' }] } },
            ],
            [
                'a reference to something that is neither a profile nor a scenario',
                {
                    ...imported,
                    report: { refsBlocked: [{ holder: { kind: 'rule', number: 1 }, refers: 'rule', name: 'x' }] },
                },
            ],
            [
                'a reference with a rule number that is not a whole number',
                {
                    ...imported,
                    report: {
                        refsBlocked: [{ holder: { kind: 'rule', number: 1.5 }, refers: 'profile', name: 'x' }],
                    },
                },
            ],
            [
                'a reference whose invalid flag is not true',
                {
                    ...imported,
                    report: {
                        refsBlocked: [
                            { holder: { kind: 'rule', number: 1 }, refers: 'profile', name: 'x', invalid: false },
                        ],
                    },
                },
            ],
            [
                'a challenge holder with a title that is not text',
                {
                    ...imported,
                    report: {
                        refsBlocked: [
                            { holder: { kind: 'challenge', id: '1', title: 5 }, refers: 'scenario', name: 'x' },
                        ],
                    },
                },
            ],
            [
                'a holder that is not an object',
                { ...imported, report: { refsBlocked: [{ holder: 'rule', refers: 'profile', name: 'x' }] } },
            ],
            ['an acknowledged that is not a boolean', { ...imported, acknowledged: 'no' }],
            ['an at that is not a string', { ...imported, at: 4 }],
        ])('is dropped with %s', (_what, value) => {
            // The warning of an unchanged invalid file is said once, so another one comes between the cases.
            seed({ defaults: { exposure: -1 } });
            settings.loadSettings();
            mockWarning.mockClear();
            seed({ imported: value });
            expect(settings.loadSettings().imported).toBeUndefined();
            expect(warnings()).toEqual([`${INVALID}imported`]);
        });
    });

    test('the same invalid file warns once; a different one warns again, on one line', () => {
        seed({ challenges: { 'a\nb': 1 } });
        settings.loadSettings();
        settings.loadSettings();
        expect(warnings()).toEqual([`${INVALID}challenges.a b`]);

        seed({ defaults: { exposure: -1 } });
        settings.loadSettings();
        expect(warnings()).toHaveLength(2);
    });
});
