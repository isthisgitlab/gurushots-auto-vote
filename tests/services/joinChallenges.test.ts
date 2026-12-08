/**
 * Tests for services/joinChallenges.ts — the paid-spend safety model:
 * photo-first ordering, unlock/submit idempotency, the double-spend lock,
 * budget accounting, cancellation, and the null-bankroll fail-safe.
 */

jest.mock('../../src/ts/core/logger', () => {
    const level = { info: jest.fn(), error: jest.fn(), debug: jest.fn(), success: jest.fn(), warning: jest.fn() };
    // The T-methods render through the real catalog and land on the same level
    // fn, so assertions written against the plain methods keep passing.
    const { renderLogTemplate } = require('../helpers/logTemplate') as typeof import('../helpers/logTemplate');
    const t = (line: LogMock) => (key: string, params: unknown[], data?: unknown) =>
        line(renderLogTemplate(key, params), data);
    return {
        withCategory: jest.fn(() => ({
            ...level,
            infoT: jest.fn(t(level.info)),
            warningT: jest.fn(t(level.warning)),
            errorT: jest.fn(t(level.error)),
        })),
        challengeTag: (c: { id?: string | number } | null) => `challenge ${c?.id}`,
    };
});
// The Preferences the Android app window and the background service share (one SharedPreferences file).
const sharedPrefs = new Map<string, string>();
const failingPrefReads = new Set<string>();
jest.mock(
    '@capacitor/preferences',
    () => ({
        Preferences: {
            set: async ({ key, value }: { key: string; value: string }) => {
                sharedPrefs.set(key, value);
            },
            get: async ({ key }: { key: string }) => {
                if (failingPrefReads.has(key)) throw new Error('bridge down');
                return { value: sharedPrefs.get(key) ?? null };
            },
        },
    }),
    { virtual: true },
);
jest.mock('../../src/ts/core/voting/cancellation', () => ({ isCancelled: jest.fn(() => false) }));
jest.mock('../../src/ts/core/services/semantic/assets', () => {
    const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const path = jest.requireActual<typeof import('node:path')>('node:path');
    return {
        ASSET_NAME: 'semantic-vectors.json',
        loadLexiconAsset: async (): Promise<unknown> =>
            JSON.parse(fs.readFileSync(path.join(__dirname, '../../src/assets/semantic-vectors.json'), 'utf8')),
        __resetForTests: () => {},
    };
});
jest.mock('../../src/ts/core/services/autoFill', () => ({
    // The join's chosen-photos helpers are reached through this facade; they are the real ones.
    ...jest.requireActual<typeof import('../../src/ts/core/services/autoFill/chosenPhotos')>(
        '../../src/ts/core/services/autoFill/chosenPhotos',
    ),
    ...jest.requireActual<typeof import('../../src/ts/core/services/autoFill/chosenWalkMemo')>(
        '../../src/ts/core/services/autoFill/chosenWalkMemo',
    ),
    fetchCandidatesForChallenge: jest.fn(async () => [{ id: 'imgA', permission: { allowed: true } }]),
    resolveSemanticScores: jest.fn(async () => null),
}));
jest.mock('../../src/ts/core/services/photoPicker', () => ({
    ...jest.requireActual<typeof import('../../src/ts/core/services/photoPicker')>(
        '../../src/ts/core/services/photoPicker',
    ),
    buildChosenCandidates: jest.fn(() => ({ scored: [], chosenIds: null, orderedIds: [] })),
    finalizePick: jest.fn(() => ['imgA']),
    jointInputsOf: jest.fn(() => new Map()),
}));
jest.mock('../../src/ts/core/services/visionVerifier', () => ({
    rankVisually: jest.fn(async (challenge: unknown, ids: string[], eligible: unknown, wantCount: number) =>
        ids.slice(0, wantCount),
    ),
}));
jest.mock('../../src/ts/core/settings', () => {
    const getEffectiveSetting = jest.fn((key: string) => {
        const map: Record<string, unknown> = {
            autoJoin: true,
            autoJoinTypes: '',
            autoJoinMaxCoins: 150,
            autoJoinCycleCoinBudget: 300,
            submitWithoutTagMatch: true,
        };
        return map[key];
    });
    return {
        getEffectiveSetting,
        // The pass captures the installation's join settings together as it starts; with no installation scenario they are the
        // same values the tests give the effective read (a test overrides them through getEffectiveSetting).
        captureInstallationSettings: jest.fn((keys: string[]) => ({
            ok: true,
            values: Object.fromEntries(keys.map((key) => [key, getEffectiveSetting(key)])),
        })),
        getEffectiveTagSetting: jest.fn(() => []),
        getTitleRules: jest.fn(() => []),
        getChallengeProfiles: jest.fn(() => ({})),
        resolveRuleSetting: jest.fn(() => null),
        resolveRuleSettingGroup: jest.fn(() => null),
        hasRuleJoinOptIn: jest.fn(() => false),
        getChallengeOverride: jest.fn(() => null),
        getSetting: jest.fn(() => false),
        scenarioSubjectAvailable: jest.fn(() => true),
    };
});

import cancellationModule = require('../../src/ts/core/voting/cancellation');
const cancellation = jest.mocked(cancellationModule);
import photoPickerModule = require('../../src/ts/core/services/photoPicker');
const photoPicker = jest.mocked(photoPickerModule);
import settingsModule = require('../../src/ts/core/settings');
const settings = jest.mocked(settingsModule);
import type * as joinChallengesModule from '../../src/ts/core/services/joinChallenges';
import type * as autoFillModule from '../../src/ts/core/services/autoFill';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import type { RawJsonStore } from '../../src/ts/core/types/stores';
import type { AndroidHeadlessStore } from '../../src/ts/core/types/settings';
import type { RuleMatchChallenge } from '../../src/ts/core/types/settings';
import { invalid } from '../helpers/invalid';
import { createWebviewStorage } from '../../src/ts/platforms/webview/store';
import { installHeadlessTestPlatform, installWebviewTestPlatform } from '../helpers/platform';
import { isPlainObject } from '../../src/ts/core/plainObject';
import {
    clearUnlocked,
    findClaim,
    markJoined,
    claimUnlock,
    pruneClosedClaims,
    readUnlockedState,
} from '../../src/ts/core/services/joinChallenges/unlockMarker';
import { resolveCandidateConfig } from '../../src/ts/core/services/joinChallenges/settingsResolution';
import type { JoinDeps } from '../../src/ts/core/services/joinChallenges';
import type { acquireUnlockLock as AcquireUnlockLock } from '../../src/ts/core/joinStateStore';
import { parseJsonObject } from '../helpers/parseJson';
// Whether this call recorded the unlock claim (the others found one there, or could not write).
const recorded = async (...args: Parameters<typeof claimUnlock>): Promise<boolean> =>
    (await claimUnlock(...args)).status === 'recorded';
const {
    performJoin,
    runJoinPass,
    joinChallengeSingle,
    forgetUnconfirmedPayment,
    resolveJoinSetting,
    isAutoJoinActive,
    inFlight,
} = require('../../src/ts/core/services/joinChallenges') as typeof joinChallengesModule;

// The logger factory above: withCategory() hands back one shared level object.
type LogMock = jest.Mock<void, [message: string, data?: unknown]>;
type LoggerMock = { withCategory: () => Record<'info' | 'error' | 'debug' | 'success' | 'warning', LogMock> };

// The facade's rule readers take a CHALLENGE (so a rule keyed on tags, type,
// photo count or runtime can match on the candidate itself).
const titleOf = (target: { title?: unknown } | null | undefined) => target?.title;

// The facade resolves a key through the matching rules (list order, inline
// before profile). Tests describe what the rules contribute for a candidate as
// a plain map; this stands in for that cascade.
const rulesGive = (valuesFor: (target: Challenge) => Record<string, unknown>) =>
    settings.resolveRuleSetting.mockImplementation((key, target) => {
        const values = valuesFor(invalid(target)) || {};
        return Object.prototype.hasOwnProperty.call(values, key) ? { value: values[key] } : null;
    });

// The three timing keys resolve as ONE group; this stands in for
// resolveRuleSettingGroup — what the first source that sets any timing key
// contributes for a candidate. A key absent from the map counts as 0; null (no
// source sets any timing key) leaves the global timing values in force. The
// facade's own winner-picking (rule order, inline before profile) is covered in
// the settings tests; these mocks stand in for its answers.
const rulesGiveGroup = (valuesFor: (target: Challenge) => Record<string, unknown> | null) =>
    settings.resolveRuleSettingGroup.mockImplementation((_keys, target) => {
        const values = valuesFor(invalid(target));
        return values === null ? null : { values };
    });

// A claim made just now: far from any age at which claims are pruned.
const RECENT = Date.now();
// A claim after a join that went through: kept, marked joined.
const JOINED = expect.objectContaining({ joinedAt: expect.any(Number) });

// A joinState file kept in memory, as the file store would, so what is written can be read back.
const fileWith = (initial: Record<string, unknown>) => {
    let raw: string | null = JSON.stringify(initial);
    const writeRaw = jest.fn((data: string) => {
        raw = data;
    });
    const read = (): Record<string, unknown> => {
        const parsed: unknown = JSON.parse(raw ?? '{}');
        return isPlainObject(parsed) ? parsed : {};
    };
    return { readRaw: () => raw, writeRaw, read };
};

const makeStore = () => {
    let s: string | null = null;
    return { readRaw: () => s, writeRaw: (d: string) => (s = d) };
};
type Endpoint<K extends keyof JoinDeps> = Extract<NonNullable<JoinDeps[K]>, (...args: never[]) => unknown>;
const double = <K extends keyof JoinDeps>(impl: (...args: Parameters<Endpoint<K>>) => unknown) =>
    jest.fn<ReturnType<Endpoint<K>>, Parameters<Endpoint<K>>>((...args) => invalid(impl(...args)));
const abstainingRank = () =>
    double<'rankVisually'>(async (_challenge, ids, _eligible, want, options) =>
        options.skipOnAbstain ? [] : ids.slice(0, want),
    );
// Doubles of the reads most tests drive: the rows and balances carry only the fields a test reads.
const openList = (rows: unknown[]) => double<'getMemberChallenges'>(async () => rows);
const balance = (value: unknown) => double<'getBankroll'>(async () => value);
// Partial doubles: the overrides stand in for whichever endpoints a test drives.
const makeDeps = (over: Partial<JoinDeps> = {}) =>
    invalid<JoinDeps & { joinStateStore: RawJsonStore }>({
        getMemberChallenges: openList([]),
        getBankroll: balance({ coins: 1000 }),
        coinsUnlock: double<'coinsUnlock'>(async () => ({ ok: true })),
        submitToChallenge: double<'submitToChallenge'>(async () => ({ ok: true })),
        getEligiblePhotos: jest.fn(),
        getImageData: jest.fn(),
        joinStateStore: makeStore(),
        ...over,
    });

const DEFAULT_SETTINGS: Record<string, unknown> = {
    autoJoin: true,
    autoJoinTypes: '',
    autoJoinMaxCoins: 150,
    autoJoinCycleCoinBudget: 300,
    submitWithoutTagMatch: true,
};

beforeEach(() => {
    jest.clearAllMocks();
    cancellation.isCancelled.mockReturnValue(false);
    photoPicker.finalizePick.mockReturnValue(['imgA']);
    // Reset settings mocks to defaults so per-test overrides never leak.
    settings.getEffectiveTagSetting.mockReturnValue([]);
    settings.getTitleRules.mockReturnValue([]);
    settings.getChallengeProfiles.mockReturnValue({});
    settings.resolveRuleSetting.mockReturnValue(null);
    settings.resolveRuleSettingGroup.mockReturnValue(null);
    settings.hasRuleJoinOptIn.mockReturnValue(false);
    settings.getEffectiveSetting.mockImplementation((key) => DEFAULT_SETTINGS[key]);
    // With no installation scenario the captured join settings are the effective values the test gives (a test may override).
    settings.captureInstallationSettings.mockImplementation((keys) => ({
        ok: true,
        values: Object.fromEntries(keys.map((key) => [key, settings.getEffectiveSetting(key, null)])),
    }));
    inFlight.clear();
});

describe('performJoin — ordering & idempotency', () => {
    test('joins with a stronger photo after a weak themed search hit', async () => {
        const realPicker = jest.requireActual<typeof import('../../src/ts/core/services/photoPicker')>(
            '../../src/ts/core/services/photoPicker',
        );
        const realCandidates = jest.requireActual<typeof import('../../src/ts/core/services/autoFill/candidates')>(
            '../../src/ts/core/services/autoFill/candidates',
        );
        const autoFill = jest.mocked(require('../../src/ts/core/services/autoFill') as typeof autoFillModule);
        autoFill.fetchCandidatesForChallenge.mockImplementationOnce(realCandidates.fetchCandidatesForChallenge);
        photoPicker.buildChosenCandidates.mockImplementationOnce(realPicker.buildChosenCandidates);
        photoPicker.finalizePick.mockImplementationOnce(realPicker.finalizePick);
        const weak = { id: 'weak', labels: ['Portrait'], permission: { allowed: true, message: null } };
        const strong = { id: 'strong', labels: ['Flight'], permission: { allowed: true, message: null } };
        const getEligiblePhotos = double<'getEligiblePhotos'>(async (_id, _token, options) =>
            options?.search ? [weak] : [weak, strong],
        );
        const deps = makeDeps({ getEligiblePhotos, rankVisually: abstainingRank() });
        expect((await performJoin(invalid({ id: 1, title: 'Flight' }), 'tok', deps, 0)).status).toBe('joined');
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['strong'], 'tok');
    });

    test.each([
        ['Sea', 'Beach', 'Animal', 'Person'],
        ['Sea', 'Parliament', 'Architecture'],
    ])('joins with seating ahead of off-theme labels %s on visual abstention', async (...labels) => {
        const realPicker = jest.requireActual<typeof import('../../src/ts/core/services/photoPicker')>(
            '../../src/ts/core/services/photoPicker',
        );
        const autoFill = jest.mocked(require('../../src/ts/core/services/autoFill') as typeof autoFillModule);
        autoFill.fetchCandidatesForChallenge.mockResolvedValueOnce([
            { id: 'off-theme', labels, permission: { allowed: true, message: null } },
            { id: 'seating', labels: ['Chair'], permission: { allowed: true, message: null } },
        ]);
        photoPicker.buildChosenCandidates.mockImplementationOnce(realPicker.buildChosenCandidates);
        photoPicker.finalizePick.mockImplementationOnce(realPicker.finalizePick);
        const rankVisually = abstainingRank();
        const deps = makeDeps({ rankVisually });
        const challenge = invalid<Challenge>({
            id: 1,
            title: 'Have A Seat',
            welcome_message:
                'Capture anything that is related to sitting. It could be a person or animal sitting or simply an object made for sitting.',
        });
        expect((await performJoin(challenge, 'tok', deps, 0)).status).toBe('joined');
        expect(rankVisually.mock.calls[0][1][0]).toBe('seating');
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['seating'], 'tok');
    });

    test('free join submits, never unlocks', async () => {
        const deps = makeDeps();
        const res = await performJoin(invalid({ id: 1 }), 'tok', deps, 0);
        expect(res.status).toBe('joined');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['imgA'], 'tok');
    });

    test('a join drops the photo chooser’s cached listing of the challenge; one that fails leaves it', async () => {
        const cache =
            require('../../src/ts/core/services/libraryCache') as typeof import('../../src/ts/core/services/libraryCache');
        cache.writeListing(1, {
            photos: [],
            memberId: null,
            wonIds: [],
            wonCount: 0,
            truncated: false,
            nextStart: 0,
            allowedKnown: true,
            readAtMs: Date.now(),
        });
        cache.writeListing(2, {
            photos: [],
            memberId: null,
            wonIds: [],
            wonCount: 0,
            truncated: false,
            nextStart: 0,
            allowedKnown: true,
            readAtMs: Date.now(),
        });
        const failing = makeDeps({
            submitToChallenge: double<'submitToChallenge'>(async () => ({ ok: false, raw: null })),
        });
        await performJoin(invalid({ id: 1 }), 'tok', failing, 0);
        expect(cache.readFresh(1)).not.toBeNull();
        await performJoin(invalid({ id: 1 }), 'tok', makeDeps(), 0);
        expect(cache.readFresh(1)).toBeNull();
        expect(cache.readFresh(2)).not.toBeNull();
        cache.clearLibraryCache();
    });

    test('joins with the visually re-ranked photo from a 12-photo shortlist', async () => {
        settings.getEffectiveSetting.mockImplementation(
            (key) => ({ ...DEFAULT_SETTINGS, submitWithoutTagMatch: false })[key],
        );
        photoPicker.finalizePick.mockReturnValue(['imgA', 'imgB']);
        const rankVisually = jest.fn(async () => ['imgB']);
        const challenge = { id: 3, title: 'Glorious Green Leaves' };
        const deps = makeDeps({ rankVisually });
        const res = await performJoin(invalid(challenge), 'tok', deps, 0);
        expect(res.status).toBe('joined');
        expect(photoPicker.buildChosenCandidates).toHaveBeenCalledWith(
            challenge,
            expect.any(Array),
            expect.any(Object),
        );
        expect(photoPicker.finalizePick).toHaveBeenCalledWith(expect.any(Array), 12, null, null);
        expect(rankVisually).toHaveBeenCalledWith(challenge, ['imgA', 'imgB'], expect.any(Array), 1, {
            logger: expect.any(Object),
            ignoreWords: null,
            skipOnAbstain: true,
            jointInputs: expect.any(Map),
            loadVotes: expect.any(Function),
        });
        expect(deps.submitToChallenge).toHaveBeenCalledWith(3, ['imgB'], 'tok');
    });

    test.each([0, 100])('visual abstention with fallback off stops a fresh join costing %i', async (cost) => {
        settings.getEffectiveSetting.mockImplementation(
            (key) => ({ ...DEFAULT_SETTINGS, submitWithoutTagMatch: false })[key],
        );
        const rankVisually = abstainingRank();
        const deps = makeDeps({ rankVisually });
        expect((await performJoin(invalid({ id: 1 }), 'tok', deps, cost)).status).toBe('skipped-no-photo');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(rankVisually).toHaveBeenCalledWith(
            expect.anything(),
            ['imgA'],
            expect.any(Array),
            1,
            expect.objectContaining({ skipOnAbstain: true }),
        );
    });

    test('a rule disables fallback above the global setting and preserves a paid claim', async () => {
        rulesGive(() => ({ submitWithoutTagMatch: false }));
        const store = fileWith({ '1': { unlockedAt: RECENT } });
        const rankVisually = abstainingRank();
        const deps = makeDeps({ joinStateStore: store, rankVisually });
        expect((await performJoin(invalid({ id: 1 }), 'tok', deps, 100)).status).toBe('charged-pending-submit');
        expect(store.read()).toEqual({ '1': { unlockedAt: RECENT } });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(rankVisually).toHaveBeenCalledWith(
            expect.anything(),
            expect.any(Array),
            expect.any(Array),
            1,
            expect.objectContaining({ skipOnAbstain: true }),
        );
    });

    test.each(['fallback on', 'manual join'] as const)('%s retains the photo on visual abstention', async (mode) => {
        settings.getEffectiveSetting.mockImplementation(
            (key) => ({ ...DEFAULT_SETTINGS, submitWithoutTagMatch: mode === 'fallback on' })[key],
        );
        const rankVisually = abstainingRank();
        const deps = makeDeps({ rankVisually });
        expect((await performJoin(invalid({ id: 1 }), 'tok', deps, 0, { manual: mode === 'manual join' })).status).toBe(
            'joined',
        );
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['imgA'], 'tok');
        expect(rankVisually).toHaveBeenCalledWith(
            expect.anything(),
            expect.any(Array),
            expect.any(Array),
            1,
            expect.objectContaining({ skipOnAbstain: false }),
        );
    });

    test('no eligible photo → skip, NO coins spent', async () => {
        photoPicker.finalizePick.mockReturnValue([]);
        const deps = makeDeps();
        const res = await performJoin(invalid({ id: 1 }), 'tok', deps, 100);
        expect(res.status).toBe('skipped-no-photo');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('paid join: unlock then submit, marker kept and marked joined on success', async () => {
        const deps = makeDeps();
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100);
        expect(res).toMatchObject({ status: 'joined', charged: 100 });
        expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
        const state = parseJsonObject(deps.joinStateStore.readRaw() || '{}');
        expect(state['7']).toEqual(JOINED);
    });

    test('unlock ok but submit fails → charged-pending-submit + marker persisted; retry does NOT re-unlock', async () => {
        const deps = makeDeps({
            submitToChallenge: jest.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true }),
        });
        const first = await performJoin(invalid({ id: 9 }), 'tok', deps, 100);
        expect(first).toMatchObject({ status: 'charged-pending-submit', charged: 100 });
        expect(parseJsonObject(deps.joinStateStore.readRaw()!)['9']).toBeDefined();
        expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);

        // Retry: marker present → skip unlock, submit only.
        const second = await performJoin(invalid({ id: 9 }), 'tok', deps, 100);
        expect(second.status).toBe('joined');
        expect(deps.coinsUnlock).toHaveBeenCalledTimes(1); // NOT called again
        expect(parseJsonObject(deps.joinStateStore.readRaw() || '{}')['9']).toEqual(JOINED);
    });

    test('a refusal (the body says no) → failed-no-charge, no submit, the claim given back', async () => {
        const store = fileWith({});
        const deps = makeDeps({
            coinsUnlock: double<'coinsUnlock'>(async () => ({ ok: false, raw: { success: false } })),
            joinStateStore: store,
        });
        const res = await performJoin(invalid({ id: 3 }), 'tok', deps, 100);
        expect(res.status).toBe('failed-no-charge');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(store.read()).toEqual({});
    });

    describe('an unlock that got no answer (a timeout, a reset, a 5xx) may have charged', () => {
        const noAnswer = { ok: false, raw: null, unclear: true };
        const unclear = (store: ReturnType<typeof fileWith>, over: Partial<JoinDeps> = {}) =>
            makeDeps({
                coinsUnlock: double<'coinsUnlock'>(async () => noAnswer),
                getBankroll: balance({ coins: 500 }),
                joinStateStore: store,
                ...over,
            });

        test('the claim stays, flagged unconfirmed; nothing is submitted and no balance is read', async () => {
            const store = fileWith({});
            const deps = unclear(store);
            const res = await performJoin(invalid({ id: 3 }), 'tok', deps, 100);
            expect(res).toEqual({
                status: 'charged-pending-submit',
                charged: 0,
                maybeCharged: 100,
                reason: 'unconfirmed',
            });
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(store.read()).toEqual({ '3': { unlockedAt: expect.any(Number), unconfirmed: true } });
            expect(deps.getBankroll).not.toHaveBeenCalled();
        });

        test('no answer object at all is the same', async () => {
            const store = fileWith({});
            const deps = unclear(store, { coinsUnlock: double<'coinsUnlock'>(async () => undefined) });
            expect((await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).status).toBe('charged-pending-submit');
            expect(Object.keys(store.read())).toEqual(['3']);
        });

        test('with no store (mock mode) there is no claim to flag', async () => {
            const mock = makeDeps({ coinsUnlock: double<'coinsUnlock'>(async () => noAnswer), joinStateStore: null });
            expect((await performJoin(invalid({ id: 3 }), 'tok', mock, 100)).reason).toBe('unconfirmed');
        });

        test('a claim that is gone when it would be flagged is not invented, and no "I wasn\'t charged" is offered for it', async () => {
            // A store that reads back empty whatever is written.
            const forgetful = { readRaw: () => '{}', writeRaw: jest.fn<void, [string]>() };
            const deps = unclear(invalid<ReturnType<typeof fileWith>>(forgetful));
            expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({
                status: 'charged-pending-submit',
                charged: 0,
                maybeCharged: 100,
            });
            expect(forgetful.writeRaw).toHaveBeenCalledTimes(1);
            const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
            expect(logged.withCategory().error.mock.calls.map(([msg]) => msg)).toContain(
                'challenge 3: the unlock marker could not be flagged as unconfirmed — it stays as a charged one',
            );
        });

        test.each([new Error('disk full'), new Error('')])(
            'a claim that cannot be flagged stays as it was: paid, never cleared (%s)',
            async (failure) => {
                let raw: string | null = null;
                let writes = 0;
                const store = {
                    readRaw: () => raw,
                    writeRaw: (data: string) => {
                        if (++writes > 1) throw failure;
                        raw = data;
                    },
                };
                const deps = unclear(invalid<ReturnType<typeof fileWith>>(store));
                // A claim whose flag was not written reads as a confirmed one: worded as charged, with nothing to forget.
                const outcome = await performJoin(invalid({ id: 3 }), 'tok', deps, 100);
                expect(outcome).toMatchObject({ status: 'charged-pending-submit', maybeCharged: 100 });
                expect(outcome.reason).toBeUndefined();
                expect(JSON.parse(raw ?? '{}')).toEqual({ '3': { unlockedAt: expect.any(Number) } });
                const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
                expect(
                    logged
                        .withCategory()
                        .warning.mock.calls.some(([msg]) =>
                            String(msg).startsWith('could not flag the unlock marker for 3 as unconfirmed:'),
                        ),
                ).toBe(true);
            },
        );

        test('the next attempt only submits: it never unlocks a second time, and a submit that fails says unconfirmed', async () => {
            const store = fileWith({});
            await performJoin(invalid({ id: 3 }), 'tok', unclear(store), 100);
            const failing = makeDeps({
                joinStateStore: store,
                submitToChallenge: double<'submitToChallenge'>(async () => ({ ok: false, raw: null })),
            });
            expect(await performJoin(invalid({ id: 3 }), 'tok', failing, 100)).toEqual({
                status: 'charged-pending-submit',
                charged: 0,
                reason: 'unconfirmed',
            });
            const second = makeDeps({ joinStateStore: store });
            expect((await performJoin(invalid({ id: 3 }), 'tok', second, 100)).status).toBe('joined');
            expect(second.coinsUnlock).not.toHaveBeenCalled();
            expect(second.submitToChallenge).toHaveBeenCalledTimes(1);
            expect(store.read()).toEqual({ '3': JOINED });
        });

        test('a refusal (nothing processed) gives the claim back, whether or not the body said anything', async () => {
            for (const refusal of [
                { ok: false, raw: null },
                { ok: false, raw: { success: false } },
            ]) {
                const store = fileWith({});
                const deps = unclear(store, { coinsUnlock: double<'coinsUnlock'>(async () => refusal) });
                expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({
                    status: 'failed-no-charge',
                    charged: 0,
                });
                expect(store.read()).toEqual({});
            }
        });
    });

    test('claim cannot be persisted → NO coins spent (no coinsUnlock call)', async () => {
        const brokenStore = {
            readRaw: () => null,
            writeRaw: () => {
                throw new Error('disk full');
            },
        };
        const deps = makeDeps({ joinStateStore: brokenStore });
        const res = await performJoin(invalid({ id: 11 }), 'tok', deps, 100);
        expect(res.status).toBe('failed-no-charge');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('claim is persisted BEFORE the charge (unlock sees the marker on disk)', async () => {
        const store = makeStore();
        const deps = makeDeps({
            joinStateStore: store,
            coinsUnlock: double<'coinsUnlock'>(async (id) => {
                // The claim must already be on disk at the moment we spend.
                expect(parseJsonObject(store.readRaw()!)[String(id)]).toBeDefined();
                return { ok: true };
            }),
        });
        const res = await performJoin(invalid({ id: 12 }), 'tok', deps, 100);
        expect(res.status).toBe('joined');
    });

    test('in-flight lock rejects a concurrent join for the same challenge', async () => {
        inFlight.add('5');
        const deps = makeDeps();
        const res = await performJoin(invalid({ id: 5 }), 'tok', deps, 100);
        expect(res.status).toBe('busy');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('cancellation before unlock → failed-no-charge, no spend', async () => {
        cancellation.isCancelled.mockReturnValue(true);
        const deps = makeDeps();
        const res = await performJoin(invalid({ id: 8 }), 'tok', deps, 100);
        expect(res.status).toBe('failed-no-charge');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('cancelling a retry of an already-charged join reports pending-submit, not "no charge"', async () => {
        const store = makeStore();
        store.writeRaw(JSON.stringify({ 14: { unlockedAt: RECENT } })); // prior cycle already unlocked
        cancellation.isCancelled.mockReturnValue(true);
        const deps = makeDeps({ joinStateStore: store });
        const res = await performJoin(invalid({ id: 14 }), 'tok', deps, 100);
        expect(res.status).toBe('charged-pending-submit');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('corrupt join-state → refuse to spend (fail-safe)', async () => {
        const corruptStore = { readRaw: () => 'not json{{', writeRaw: jest.fn() };
        const deps = makeDeps({ joinStateStore: corruptStore });
        const res = await performJoin(invalid({ id: 15 }), 'tok', deps, 100);
        expect(res.status).toBe('failed-no-charge');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('cross-process lock held → busy, no spend', async () => {
        const deps = makeDeps({ acquireUnlockLock: jest.fn(() => ({ ok: false, release: () => {} })) });
        const res = await performJoin(invalid({ id: 16 }), 'tok', deps, 100);
        expect(res.status).toBe('busy');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('cross-process lock is released after the unlock section', async () => {
        const release = jest.fn();
        const acquire = jest.fn((_id: string | number) => ({ ok: true, release }));
        const deps = makeDeps({ acquireUnlockLock: acquire });
        await performJoin(invalid({ id: 17 }), 'tok', deps, 100);
        // The unlock section and the removal of the claim after the submit take the challenge's lock; each change
        // of the claims file takes the file's own. Every lock taken is let go.
        expect(acquire.mock.calls.filter(([id]) => id === 17)).toHaveLength(2);
        expect(acquire.mock.calls.filter(([id]) => id === 'joinstate')).toHaveLength(2);
        expect(release).toHaveBeenCalledTimes(acquire.mock.calls.length);
    });
});

describe('a paid join the pass decided: the price is read again right before the claim', () => {
    const open = (cost: number | undefined, id = 7) => [{ id, join_coins: cost }];
    const warned = () => invalid<LoggerMock>(require('../../src/ts/core/logger')).withCategory().warning;

    test('a price that is unchanged joins', async () => {
        const deps = makeDeps({ getMemberChallenges: openList(open(100)) });
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100, { priceCeiling: 100 });
        expect(res).toMatchObject({ status: 'joined', charged: 100 });
        expect(deps.getMemberChallenges).toHaveBeenCalledWith('tok', 'open');
        expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
    });

    test('a price that fell joins', async () => {
        const deps = makeDeps({ getMemberChallenges: openList(open(80)) });
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100, { priceCeiling: 100 });
        expect(res.status).toBe('joined');
    });

    test('a price that rose is refused: no claim is written and nothing is unlocked', async () => {
        const store = fileWith({});
        const deps = makeDeps({ getMemberChallenges: openList(open(120)), joinStateStore: store });
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100, { priceCeiling: 100 });
        // Carries the new price, for the caller that asks again.
        expect(res).toEqual({ status: 'failed-no-charge', charged: 0, priceNow: 120 });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(store.writeRaw).not.toHaveBeenCalled();
        expect(warned()).toHaveBeenCalledWith(expect.stringContaining('the price rose from 100 to 120'), null);
    });

    test.each([
        ['the challenge is no longer on the open list', open(100, 8)],
        ['the list has no price for it', open(undefined)],
    ])('%s: the price cannot be read again, so nothing is spent', async (_label, rows) => {
        const deps = makeDeps({ getMemberChallenges: openList(rows) });
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100, { priceCeiling: 100 });
        expect(res.status).toBe('failed-no-charge');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(warned()).toHaveBeenCalledWith(expect.stringContaining('could not be read again'), null);
    });

    test.each([
        ['full', [{ id: 7, join_coins: 100, players: 100, max_players: 100 }]],
        ['price-unknown', [{ id: 7, join_coins: 0, member: { submit_state: 'join_unlock' } }]],
    ])('a live read that says the challenge is %s refuses the spend before coins_unlock', async (_label, rows) => {
        const deps = makeDeps({ getMemberChallenges: openList(rows) });
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100, { priceCeiling: 100 });
        expect(res).toEqual({ status: 'failed-no-charge', charged: 0 });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(warned()).toHaveBeenCalledWith(expect.stringContaining('not spending coins'), null);
    });

    test('a list that cannot be read at all spends nothing', async () => {
        const deps = makeDeps({ getMemberChallenges: double<'getMemberChallenges'>(async () => null) });
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100, { priceCeiling: 100 });
        expect(res.status).toBe('failed-no-charge');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test.each([
        ['an error', new Error('offline'), 'offline'],
        ['a bare value', 'plain', 'plain'],
    ])('a list read that throws %s spends nothing', async (_label, thrown, said) => {
        const deps = makeDeps({
            getMemberChallenges: double<'getMemberChallenges'>(async () => {
                throw thrown;
            }),
        });
        const res = await performJoin(invalid({ id: 7 }), 'tok', deps, 100, { priceCeiling: 100 });
        expect(res.status).toBe('failed-no-charge');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(warned()).toHaveBeenCalledWith(expect.stringContaining(said), null);
    });

    test('a claim that already exists is only submitted: the price is not asked again', async () => {
        const deps = makeDeps({
            getMemberChallenges: openList(open(500)),
            submitToChallenge: jest.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true }),
        });
        await performJoin(invalid({ id: 9 }), 'tok', deps, 100);
        const second = await performJoin(invalid({ id: 9 }), 'tok', deps, 100, { priceCeiling: 100 });
        expect(second.status).toBe('joined');
        expect(deps.getMemberChallenges).not.toHaveBeenCalled();
    });

    test('the automatic pass hands its decision price to the join: a rise between decision and claim refuses it', async () => {
        const open = jest
            .fn<ReturnType<Endpoint<'getMemberChallenges'>>, Parameters<Endpoint<'getMemberChallenges'>>>()
            .mockResolvedValueOnce(invalid([{ id: 1, join_coins: 100, type: 'flash' }]))
            .mockResolvedValue(invalid([{ id: 1, join_coins: 140, type: 'flash' }]));
        const deps = makeDeps({ getMemberChallenges: open });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([{ id: 1, status: 'failed-no-charge' }]);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });
});

describe('isAutoJoinActive', () => {
    test('true when the master default is on', () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? true : DEFAULT_SETTINGS[k]));
        expect(isAutoJoinActive()).toBe(true);
    });
    test('true when a rule profile enables it even with master off', () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockReturnValue([{ title: 'X', profile: 'p' }]);
        settings.getChallengeProfiles.mockReturnValue({ p: { autoJoin: true } });
        expect(isAutoJoinActive()).toBe(true);
    });
    test('a title-less rule whose profile enables it arms too', () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockReturnValue([{ title: '', pics: 4, profile: 'Quad' }]);
        settings.getChallengeProfiles.mockReturnValue({ Quad: { autoJoin: true } });
        expect(isAutoJoinActive()).toBe(true);
    });
    test('false when master off and no profile enables it', () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockReturnValue([
            { title: 'Tagged', mustIncludeTags: ['x'] },
            { title: 'Off', profile: 'p' },
            { title: 'Unknown', profile: 'missing' },
        ]);
        settings.getChallengeProfiles.mockReturnValue({ p: { autoJoin: false } });
        expect(isAutoJoinActive()).toBe(false);
        // Profiles are read once per check, not once per rule.
        expect(settings.getChallengeProfiles).toHaveBeenCalledTimes(1);
    });
    test('a facade returning no profile map is treated as empty', () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockReturnValue([{ title: 'X', profile: 'p' }, invalid(null)]);
        settings.getChallengeProfiles.mockReturnValue(invalid(null));
        expect(isAutoJoinActive()).toBe(false);
    });
});

describe('resolveJoinSetting', () => {
    test('returns the value the rules resolve, passing the whole candidate', () => {
        rulesGive(() => ({ autoJoinMaxCoins: 50 }));
        settings.getEffectiveSetting.mockReturnValue(999);
        const candidate = { title: 'X', tags: ['Exhibition'], max_photo_submits: 4 };
        expect(resolveJoinSetting('autoJoinMaxCoins', invalid(candidate))).toBe(50);
        expect(settings.resolveRuleSetting).toHaveBeenCalledWith('autoJoinMaxCoins', candidate);
    });

    test('no rule sets the key → global default', () => {
        settings.getEffectiveSetting.mockReturnValue(7);
        expect(resolveJoinSetting('autoJoinMaxCoins', invalid({ title: 'X' }))).toBe(7);
        expect(settings.getEffectiveSetting).toHaveBeenCalledWith('autoJoinMaxCoins', null);
    });

    test('a rule false is honored, not treated as absent', () => {
        rulesGive(() => ({ autoJoin: false }));
        settings.getEffectiveSetting.mockReturnValue(true);
        expect(resolveJoinSetting('autoJoin', invalid({ title: 'X' }))).toBe(false);
    });

    test('a rule 0 window is honored, not treated as absent', () => {
        rulesGive(() => ({ autoJoinWithinHoursOfEnd: 0 }));
        settings.getEffectiveSetting.mockReturnValue(24);
        expect(resolveJoinSetting('autoJoinWithinHoursOfEnd', invalid({ title: 'X' }))).toBe(0);
    });

    test('degrades to the global default when the settings facade has no rule resolver', () => {
        // An older persisted facade has no resolveRuleSetting at all; the
        // optional call must not throw mid-pass.
        const saved = settings.resolveRuleSetting;
        delete (settings as { resolveRuleSetting?: unknown }).resolveRuleSetting;
        try {
            settings.getEffectiveSetting.mockReturnValue(7);
            expect(resolveJoinSetting('autoJoinMaxCoins', invalid({ title: 'X' }))).toBe(7);
        } finally {
            settings.resolveRuleSetting = saved;
        }
    });
});

describe('runJoinPass', () => {
    test('does nothing when the master is off AND there are no title rules', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : undefined));
        settings.getTitleRules.mockReturnValue([]);
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash' }]) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.ran).toBe(false);
        expect(deps.getMemberChallenges).not.toHaveBeenCalled();
    });

    test('the installation settings are captured together as the pass starts, and the whole pass runs on them', async () => {
        const captured = settings.captureInstallationSettings;
        captured.mockImplementation((keys) => ({
            ok: true,
            values: Object.fromEntries(keys.map((key) => [key, key === 'autoJoinCycleCoinBudget' ? 120 : false])),
        }));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 100, type: 'flash' },
                { id: 2, join_coins: 100, type: 'flash' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(captured).toHaveBeenCalledTimes(1);
        expect(captured).toHaveBeenCalledWith([
            'autoJoinCycleCoinBudget',
            'missionJoinEarly',
            'autoJoinShortChallengesImmediately',
        ]);
        // the captured budget of 120 pays for one 100-coin join, not two
        expect(res.results.map((result) => result.status)).toEqual(['joined', 'skipped:over-cycle-budget']);
    });

    test('a setting the installation cannot read means no join this cycle, said so, with nothing requested', async () => {
        settings.captureInstallationSettings.mockReturnValue({
            ok: false,
            key: 'autoJoinCycleCoinBudget',
            reason: 'the published settings of this phase have expired',
        });
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash' }]) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res).toEqual({ ran: false, joined: 0, results: [] });
        expect(deps.getMemberChallenges).not.toHaveBeenCalled();
        expect(deps.getBankroll).not.toHaveBeenCalled();
        expect(invalid<LoggerMock>(require('../../src/ts/core/logger')).withCategory().warning).toHaveBeenCalledWith(
            'no joins this cycle: autoJoinCycleCoinBudget is unavailable (the published settings of this phase have expired)',
            null,
        );
    });

    test('the pass is not asked for settings while joining is off: nothing is said about an unavailable one', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : undefined));
        await runJoinPass('tok', Date.now(), makeDeps());
        expect(settings.captureInstallationSettings).not.toHaveBeenCalled();
    });

    test('master off with only photo-tag rules (no join profile) → pass short-circuits, no API calls', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        // A rule that only adds photo tags carries no profile that enables
        // autoJoin, so nothing arms the pass → it must not run.
        settings.getTitleRules.mockReturnValue([{ title: 'Tagged', mustIncludeTags: ['x'] }]);
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash' }]) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.ran).toBe(false);
        expect(deps.getMemberChallenges).not.toHaveBeenCalled();
        expect(deps.getBankroll).not.toHaveBeenCalled();
    });

    test('master off but a rule profile enables autoJoin → that title joins, others skip (master → profile)', async () => {
        // Master default off; but rules exist and the profiled title turns
        // autoJoin on for itself.
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockReturnValue([{ title: 'Joinable', profile: 'p' }]);
        settings.getChallengeProfiles.mockReturnValue({ p: { autoJoin: true } });
        rulesGive((target) => (titleOf(target) === 'Joinable' ? { autoJoin: true } : {}));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Joinable' },
                { id: 2, join_coins: 0, type: 'flash', title: 'Other' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        const byId = Object.fromEntries(res.results.map((r) => [r.id, r.status])) as Record<string, string>;
        expect(byId[1]).toBe('joined');
        expect(byId[2]).toBe('skipped:autojoin-off');
        expect(res.joined).toBe(1);
    });

    test('a candidate whose scenario settings are unavailable is left alone, the others join', async () => {
        settings.scenarioSubjectAvailable.mockImplementation((id) => String(id) !== '1');
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Bound' },
                { id: 2, join_coins: 0, type: 'flash', title: 'Other' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        const byId = Object.fromEntries(res.results.map((r) => [r.id, r.status])) as Record<string, string>;
        expect(byId[1]).toBe('skipped:scenario-unavailable');
        expect(byId[2]).toBe('joined');
        settings.scenarioSubjectAvailable.mockReset().mockReturnValue(true);
    });

    test('master ON but a rule disables autoJoin → that title is skipped, others join', async () => {
        // Safety-relevant mirror of the enable case: an explicit false from the
        // rules must win over the master-on default (hasOwnProperty, not truthy).
        rulesGive((target) => (titleOf(target) === 'Excluded' ? { autoJoin: false } : {}));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Excluded' },
                { id: 2, join_coins: 0, type: 'flash', title: 'Other' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        const byId = Object.fromEntries(res.results.map((r) => [r.id, r.status])) as Record<string, string>;
        expect(byId[1]).toBe('skipped:autojoin-off');
        expect(byId[2]).toBe('joined');
    });

    test('the rules see the whole candidate including close_time, so a close-time rule can skip it', async () => {
        const CLOSE = Date.UTC(2026, 5, 15, 17, 10) / 1000;
        rulesGive((target) => (Number(target.close_time) === CLOSE ? { autoJoin: false } : {}));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Closes 17:10', close_time: CLOSE },
                { id: 2, join_coins: 0, type: 'flash', title: 'Closes later', close_time: CLOSE + 600 },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        const byId = Object.fromEntries(res.results.map((r) => [r.id, r.status])) as Record<string, string>;
        expect(byId[1]).toBe('skipped:autojoin-off');
        expect(byId[2]).toBe('joined');
        expect(settings.resolveRuleSetting).toHaveBeenCalledWith(
            'autoJoin',
            expect.objectContaining({ title: 'Closes 17:10', close_time: CLOSE }),
        );
    });

    test('getTitleRules throwing with master off → pass short-circuits (fail-safe)', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockImplementation(() => {
            throw new Error('corrupt settings');
        });
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash' }]) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.ran).toBe(false);
        expect(deps.getMemberChallenges).not.toHaveBeenCalled();
    });

    test('joins free + affordable paid, respects the per-cycle budget', async () => {
        // budget 300, two paid @200 → only the first affordable
        settings.getEffectiveSetting.mockImplementation((k) => {
            const map: Record<string, unknown> = {
                autoJoin: true,
                autoJoinTypes: '',
                autoJoinMaxCoins: 250,
                autoJoinCycleCoinBudget: 300,
                submitWithoutTagMatch: true,
            };
            return map[k];
        });
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash' },
                { id: 2, join_coins: 200, type: 'flash' },
                { id: 3, join_coins: 200, type: 'flash' },
            ]),
            getBankroll: balance({ coins: 1000 }),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.joined).toBe(2); // free + first paid
        expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
        const statuses = res.results.map((r) => r.status);
        expect(statuses).toContain('skipped:over-cycle-budget');
    });

    describe('a paid challenge already paid for (an unlock claim on file): the pass only submits it', () => {
        beforeEach(() => {
            settings.getEffectiveSetting.mockImplementation((k) => {
                const map: Record<string, unknown> = {
                    autoJoin: true,
                    autoJoinTypes: '',
                    autoJoinMaxCoins: 150,
                    autoJoinCycleCoinBudget: 300,
                    submitWithoutTagMatch: true,
                };
                return map[k];
            });
        });
        const passDeps = (store: ReturnType<typeof fileWith>, coins: number, over: Partial<JoinDeps> = {}) =>
            makeDeps({
                getMemberChallenges: openList([{ id: 2, join_coins: 100, type: 'flash' }]),
                getBankroll: balance({ coins }),
                joinStateStore: store,
                ...over,
            });

        test('with a balance now below the cost (the charge lowered it) it is still submitted, and nothing is charged', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            const deps = passDeps(store, 3);
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 2, status: 'joined' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
            expect(store.read()).toEqual({ '2': JOINED });
        });

        test('the cost, the per-challenge cap and the cycle budget have no say', async () => {
            settings.getEffectiveSetting.mockImplementation(
                (k) => ({ autoJoin: true, autoJoinMaxCoins: 0, autoJoinCycleCoinBudget: 0 })[k as string],
            );
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            const deps = passDeps(store, 0);
            expect((await runJoinPass('tok', Date.now(), deps)).results).toEqual([{ id: 2, status: 'joined' }]);
        });

        test('claims that cannot be read again are not read as already paid: the join refuses the spend', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            const deps = passDeps(store, 500, { refreshJoinState: jest.fn(async () => false) });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 2, status: 'failed-no-charge' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });

        test("a marker that vanishes between the pass's read and the join's own never turns into a charge", async () => {
            const readRaw = jest
                .fn<string | null, []>()
                .mockReturnValueOnce(JSON.stringify({ '2': { unlockedAt: RECENT } }))
                .mockReturnValue(null);
            const deps = passDeps(invalid<ReturnType<typeof fileWith>>({ readRaw, writeRaw: jest.fn() }), 500);
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 2, status: 'failed-no-charge' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });

        test('a free candidate is not looked up at all', async () => {
            const readRaw = jest.fn(() => '{}');
            const deps = passDeps(invalid<ReturnType<typeof fileWith>>({ readRaw, writeRaw: jest.fn() }), 500, {
                getMemberChallenges: openList([{ id: 2, join_coins: 0, type: 'flash' }]),
            });
            await runJoinPass('tok', Date.now(), deps);
            // The join's own read, and the pruning of old claims after it (which looks at the file, not at the candidate).
            expect(readRaw).toHaveBeenCalledTimes(2);
        });
    });

    test('autoJoinExcludeTypes (raw string with spaces/case) excludes via the full pass wiring', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => {
            const map: Record<string, unknown> = {
                autoJoin: true,
                autoJoinTypes: '',
                autoJoinExcludeTypes: ' Flash , Exhibition ', // messy raw string
                autoJoinMaxCoins: 250,
                autoJoinCycleCoinBudget: 300,
                submitWithoutTagMatch: true,
            };
            return map[k];
        });
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash' },
                { id: 2, join_coins: 0, type: 'contest' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        const byId = Object.fromEntries(res.results.map((r) => [r.id, r.status])) as Record<string, string>;
        expect(byId[1]).toBe('skipped:excluded-type');
        expect(byId[2]).toBe('joined');
        expect(res.joined).toBe(1);
    });

    test('autoJoinTypes (include list) narrows the join set via the full pass wiring', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => {
            const map: Record<string, unknown> = {
                autoJoin: true,
                autoJoinTypes: ' Contest ', // include only contest (messy raw string)
                autoJoinExcludeTypes: '',
                autoJoinMaxCoins: 0,
                autoJoinCycleCoinBudget: 0,
                submitWithoutTagMatch: true,
            };
            return map[k];
        });
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash' },
                { id: 2, join_coins: 0, type: 'contest' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        const byId = Object.fromEntries(res.results.map((r) => [r.id, r.status])) as Record<string, string>;
        expect(byId[1]).toBe('skipped:out-of-scope');
        expect(byId[2]).toBe('joined');
        expect(res.joined).toBe(1);
    });

    test('a candidate that throws does not abort the rest of the pass', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => DEFAULT_SETTINGS[k]);
        const submit = jest
            .fn()
            .mockRejectedValueOnce(new Error('boom')) // first candidate blows up
            .mockResolvedValue({ ok: true }); // second joins fine
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash' },
                { id: 2, join_coins: 0, type: 'flash' },
            ]),
            submitToChallenge: submit,
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results.map((r) => r.status)).toEqual(['error', 'joined']);
        expect(res.joined).toBe(1);
    });

    test('getBankroll throwing → paid skipped, free still joins', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => DEFAULT_SETTINGS[k]);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash' },
                { id: 2, join_coins: 100, type: 'flash' },
            ]),
            getBankroll: double<'getBankroll'>(async () => {
                throw new Error('network');
            }),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.joined).toBe(1);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('null bankroll → paid skipped, free still joins', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => {
            const map: Record<string, unknown> = {
                autoJoin: true,
                autoJoinTypes: '',
                autoJoinMaxCoins: 250,
                autoJoinCycleCoinBudget: 300,
                submitWithoutTagMatch: true,
            };
            return map[k];
        });
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash' },
                { id: 2, join_coins: 100, type: 'flash' },
            ]),
            getBankroll: double<'getBankroll'>(async () => null),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.joined).toBe(1);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });
});

/**
 * The join window end-to-end through the pass: hours → seconds against the
 * candidate's own close_time, deferral rather than permanent rejection, and the
 * fail-closed behavior when close_time is absent from the payload.
 */
describe('runJoinPass — join window', () => {
    const HOUR = 3600;
    const NOW_MS = 1_700_000_000_000;
    const NOW_SEC = NOW_MS / 1000;
    const withWindow = (hours: number) =>
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinWithinHoursOfEnd' ? hours : DEFAULT_SETTINGS[k],
        );

    test('defers a candidate that is outside the window, spending nothing', async () => {
        withWindow(24);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Far', close_time: NOW_SEC + 48 * HOUR },
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.ran).toBe(true);
        expect(res.joined).toBe(0);
        expect(res.results[0].status).toBe('skipped:too-early');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('joins the same candidate once it is inside the window', async () => {
        withWindow(24);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Near', close_time: NOW_SEC + 5 * HOUR },
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(1);
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
    });

    describe('Join Early for Missions', () => {
        const far = (id: number) => ({
            id,
            join_coins: 0,
            type: 'flash',
            title: `Far ${id}`,
            close_time: NOW_SEC + 48 * HOUR,
        });
        // `joinedTurbos`: the turbo states of the already-joined challenges.
        const farDeps = (joinedTurbos: string[] = []) =>
            makeDeps({
                getMemberChallenges: openList([far(1), far(2), far(3)]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({
                    challenges: joinedTurbos.map((state, i) => ({
                        id: 100 + i,
                        member: { turbo: { state, mode: 'classic' } },
                    })),
                })),
            });
        const withJoinEarly = (on: boolean) =>
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinWithinHoursOfEnd' ? 24 : k === 'missionJoinEarly' ? on : DEFAULT_SETTINGS[k],
            );
        const statuses = (res: Awaited<ReturnType<typeof runJoinPass>>) => res.results.map((r) => r.status);
        const earlyNotices = () =>
            invalid<LoggerMock>(require('../../src/ts/core/logger'))
                .withCategory()
                .info.mock.calls.map(([msg]) => msg)
                .filter((msg) => msg.includes('early for the active mission'));
        // The one-per-pass not-completable line of the join-mission dry run.
        const notCompletableNotices = () =>
            invalid<LoggerMock>(require('../../src/ts/core/logger'))
                .withCategory()
                .info.mock.calls.map(([msg]) => msg)
                .filter((msg) => msg.includes('join mission needs'));

        test('a join mission joins early when the open list can complete it', async () => {
            withJoinEarly(true);
            const missions = { join: 2, fill: 0, turbo: 0, boost: 0, vote: 0 };
            const res = await runJoinPass('tok', NOW_MS, farDeps(), missions);
            expect(statuses(res)).toEqual(['joined', 'joined', 'skipped:too-early']);
            expect(missions.join).toBe(0);
            expect(earlyNotices()).toEqual(['joining up to 2 challenge(s) early for the active missions']);
            expect(notCompletableNotices()).toEqual([]);
        });

        test('a join mission waits for the window when the open list cannot complete it', async () => {
            withJoinEarly(true);
            const missions = { join: 4, fill: 0, turbo: 0, boost: 0, vote: 0 };
            const res = await runJoinPass('tok', NOW_MS, farDeps(), missions);
            expect(statuses(res)).toEqual(['skipped:too-early', 'skipped:too-early', 'skipped:too-early']);
            expect(missions.join).toBe(4);
            expect(earlyNotices()).toEqual([]);
            expect(notCompletableNotices()).toEqual([
                'join mission needs 4 but only 3 of the open challenges would join — waiting for the auto-join timing',
            ]);
        });

        test('a type-excluded candidate does not count toward the join mission, in open-list order', async () => {
            settings.getEffectiveSetting.mockImplementation((k) => {
                const map: Record<string, unknown> = {
                    ...DEFAULT_SETTINGS,
                    autoJoinExcludeTypes: ' Flash , Exhibition ',
                    autoJoinWithinHoursOfEnd: 24,
                    missionJoinEarly: true,
                };
                return map[k];
            });
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { id: 1, join_coins: 0, type: 'flash', close_time: NOW_SEC + 48 * HOUR },
                    { id: 2, join_coins: 0, type: 'contest', close_time: NOW_SEC + 48 * HOUR },
                ]),
            });
            const missions = { join: 2, fill: 0, turbo: 0, boost: 0, vote: 0 };
            const res = await runJoinPass('tok', NOW_MS, deps, missions);
            // The scope refusal comes before the timing window, so the excluded one is not a too-early.
            expect(statuses(res)).toEqual(['skipped:excluded-type', 'skipped:too-early']);
            expect(missions.join).toBe(2);
            expect(earlyNotices()).toEqual([]);
            expect(notCompletableNotices()).toEqual([
                'join mission needs 2 but only 1 of the open challenges would join — waiting for the auto-join timing',
            ]);
        });

        test('a join mission joins early exactly at the boundary: two qualifying for a need of two', async () => {
            withJoinEarly(true);
            const deps = makeDeps({ getMemberChallenges: openList([far(1), far(2)]) });
            const missions = { join: 2, fill: 0, turbo: 0, boost: 0, vote: 0 };
            const res = await runJoinPass('tok', NOW_MS, deps, missions);
            expect(statuses(res)).toEqual(['joined', 'joined']);
            expect(missions.join).toBe(0);
            expect(earlyNotices()).toEqual(['joining up to 2 challenge(s) early for the active missions']);
            expect(notCompletableNotices()).toEqual([]);
        });

        test('the join-mission dry run counts cumulative affordability but spends nothing', async () => {
            withJoinEarly(true);
            settings.getEffectiveSetting.mockImplementation((k) => {
                const map: Record<string, unknown> = {
                    ...DEFAULT_SETTINGS,
                    autoJoinCycleCoinBudget: 200, // funds two of the three 100-coin joins
                    autoJoinWithinHoursOfEnd: 24,
                    missionJoinEarly: true,
                };
                return map[k];
            });
            const bankrollRow = { coins: 1000 };
            const deps = makeDeps({
                getMemberChallenges: openList([far(1), far(2), far(3)].map((c) => ({ ...c, join_coins: 100 }))),
                getBankroll: double<'getBankroll'>(async () => bankrollRow),
            });
            const bankrollBefore = { ...bankrollRow };
            const budgetBefore = settings.getEffectiveSetting('autoJoinCycleCoinBudget', null);
            const res = await runJoinPass('tok', NOW_MS, deps, { join: 3, fill: 0, turbo: 0, boost: 0, vote: 0 });
            // Two affordable of three: not completable, no lift, everything defers.
            expect(statuses(res)).toEqual(['skipped:too-early', 'skipped:too-early', 'skipped:too-early']);
            expect(earlyNotices()).toEqual([]);
            expect(notCompletableNotices()).toEqual([
                'join mission needs 3 but only 2 of the open challenges would join — waiting for the auto-join timing',
            ]);
            // The dry run worked on copies: the real pass's balance and budget are untouched by it.
            expect(bankrollRow).toEqual(bankrollBefore);
            expect(settings.getEffectiveSetting('autoJoinCycleCoinBudget', null)).toBe(budgetBefore);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
        });

        test('a candidate auto-join is off for does not count toward the join mission either', async () => {
            withJoinEarly(true);
            rulesGive((target) => (titleOf(target) === 'Off' ? { autoJoin: false } : {}));
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { id: 1, join_coins: 0, type: 'flash', title: 'Off', close_time: NOW_SEC + 48 * HOUR },
                    { id: 2, join_coins: 0, type: 'flash', title: 'Far', close_time: NOW_SEC + 48 * HOUR },
                ]),
            });
            const res = await runJoinPass('tok', NOW_MS, deps, { join: 2, fill: 0, turbo: 0, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['skipped:autojoin-off', 'skipped:too-early']);
            expect(notCompletableNotices()).toEqual([
                'join mission needs 2 but only 1 of the open challenges would join — waiting for the auto-join timing',
            ]);
        });

        test('a manual-photos-only candidate does not count toward the join mission either', async () => {
            withJoinEarly(true);
            rulesGive((target) => (titleOf(target) === 'Manual' ? { manualPhotosOnly: true } : {}));
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { id: 1, join_coins: 0, type: 'flash', title: 'Manual', close_time: NOW_SEC + 48 * HOUR },
                    { id: 2, join_coins: 0, type: 'flash', title: 'Far', close_time: NOW_SEC + 48 * HOUR },
                ]),
            });
            const res = await runJoinPass('tok', NOW_MS, deps, { join: 2, fill: 0, turbo: 0, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['skipped:manual-photos-only', 'skipped:too-early']);
            expect(notCompletableNotices()).toEqual([
                'join mission needs 2 but only 1 of the open challenges would join — waiting for the auto-join timing',
            ]);
        });

        test('an unreadable balance counts no paid candidate toward the join mission', async () => {
            withJoinEarly(true);
            const deps = makeDeps({
                getMemberChallenges: openList([far(1), far(2)].map((c) => ({ ...c, join_coins: 100 }))),
                getBankroll: double<'getBankroll'>(async () => null),
            });
            const res = await runJoinPass('tok', NOW_MS, deps, { join: 2, fill: 0, turbo: 0, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['skipped:too-early', 'skipped:too-early']);
            expect(notCompletableNotices()).toEqual([
                'join mission needs 2 but only 0 of the open challenges would join — waiting for the auto-join timing',
            ]);
        });

        test('a join mission short of its need stays quiet while a turbo lift is active', async () => {
            withJoinEarly(true);
            const missions = { join: 4, fill: 0, turbo: 3, boost: 0, vote: 0 };
            const res = await runJoinPass('tok', NOW_MS, farDeps(), missions);
            // The turbo shortfall lifts the window for 3 joins; they land, but the join need of 4 stays unmet —
            // the not-completable line stays silent, since an early lift is active all the same.
            expect(statuses(res)).toEqual(['joined', 'joined', 'joined']);
            expect(missions.join).toBe(1);
            expect(missions.turbo).toBe(3);
            expect(earlyNotices()).toEqual(['joining up to 3 challenge(s) early for the active missions']);
            expect(notCompletableNotices()).toEqual([]);
        });

        test('a turbo mission joins early only for the turbos it is short of', async () => {
            withJoinEarly(true);
            // 3 wins needed; one joined challenge holds a turbo still to win, two are used or won.
            const deps = farDeps(['FREE', 'USED', 'WON']);
            const missions = { join: 0, fill: 0, turbo: 3, boost: 0, vote: 0 };
            const res = await runJoinPass('tok', NOW_MS, deps, missions);
            expect(statuses(res)).toEqual(['joined', 'joined', 'skipped:too-early']);
            // A join is not a turbo win: the turbo mission counts down only when one is won.
            expect(missions.turbo).toBe(3);
            expect(deps.getActiveChallenges).toHaveBeenCalledWith('tok');
            expect(earlyNotices()).toEqual(['joining up to 2 challenge(s) early for the active missions']);
            expect(notCompletableNotices()).toEqual([]);
        });

        test('a turbo mission joins the earliest closing challenge before later ones', async () => {
            withJoinEarly(true);
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinWithinHoursOfEnd' ? 1 : k === 'missionJoinEarly' ? true : DEFAULT_SETTINGS[k],
            );
            const deps = makeDeps({
                getMemberChallenges: openList([
                    far(1),
                    { ...far(2), title: 'Ends in two hours', close_time: NOW_SEC + 2 * HOUR },
                ]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({ challenges: [] })),
            });

            const res = await runJoinPass('tok', NOW_MS, deps, { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 });

            expect(res.results).toEqual([
                { id: 2, status: 'joined' },
                { id: 1, status: 'skipped:too-early' },
            ]);
            expect(deps.submitToChallenge).toHaveBeenCalledWith(2, ['imgA'], 'tok');
        });

        test('a turbo mission puts candidates without a close time after timed candidates', async () => {
            withJoinEarly(true);
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { ...far(1), close_time: undefined },
                    { ...far(2), close_time: NOW_SEC + 2 * HOUR },
                    { ...far(3), close_time: undefined },
                ]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({ challenges: [] })),
            });

            const res = await runJoinPass('tok', NOW_MS, deps, { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 });

            expect(res.results.map((result) => result.id)).toEqual([2, 1, 3]);
            expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
            expect(deps.submitToChallenge).toHaveBeenCalledWith(2, ['imgA'], 'tok');
        });

        test('a turbo mission skips expired and invalid close times before joining a live challenge', async () => {
            withJoinEarly(true);
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinWithinHoursOfEnd' ? 1 : k === 'missionJoinEarly' ? true : DEFAULT_SETTINGS[k],
            );
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { ...far(1), close_time: NOW_SEC - 60 },
                    { ...far(2), close_time: undefined },
                    { ...far(3), close_time: 0 },
                    { ...far(4), close_time: NOW_SEC + 2 * HOUR },
                ]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({ challenges: [] })),
            });

            const res = await runJoinPass('tok', NOW_MS, deps, { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 });

            expect(res.results).toEqual([
                { id: 3, status: 'skipped:close-time-unknown' },
                { id: 1, status: 'skipped:already-closed' },
                { id: 4, status: 'joined' },
                { id: 2, status: 'skipped:close-time-unknown' },
            ]);
            expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
            expect(deps.submitToChallenge).toHaveBeenCalledWith(4, ['imgA'], 'tok');
        });

        test('turbos waiting in joined challenges (free, playing, on the timer) cover the mission', async () => {
            withJoinEarly(true);
            const deps = farDeps(['FREE', 'IN_PROGRESS', 'TIMER']);
            const res = await runJoinPass('tok', NOW_MS, deps, { join: 0, fill: 0, turbo: 3, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['skipped:too-early', 'skipped:too-early', 'skipped:too-early']);
        });

        test('only a pending turbo of a known mode covers the mission (a mode-less one is never played)', async () => {
            withJoinEarly(true);
            const turbos = [
                { id: 100, member: { turbo: { state: 'FREE', mode: 'snap' } } },
                { id: 101, member: { turbo: { state: 'FREE' } } },
                { id: 102, member: { turbo: { state: 'FREE', mode: 'other' } } },
            ];
            const deps = makeDeps({
                getMemberChallenges: openList([far(1), far(2), far(3)]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({ challenges: turbos })),
            });
            const res = await runJoinPass('tok', NOW_MS, deps, { join: 0, fill: 0, turbo: 3, boost: 0, vote: 0 });
            // 3 wins needed, one pending Snap turbo counts: two early joins.
            expect(statuses(res)).toEqual(['joined', 'joined', 'skipped:too-early']);
        });

        test('a turbo whose timer opens after the mission expires does not suppress a timely join', async () => {
            withJoinEarly(true);
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinWithinHoursOfEnd' ? 1 : k === 'missionJoinEarly' ? true : DEFAULT_SETTINGS[k],
            );
            const deps = makeDeps({
                getMemberChallenges: openList([far(1), { ...far(2), close_time: NOW_SEC + 2 * HOUR }]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({
                    challenges: [
                        {
                            id: 100,
                            close_time: NOW_SEC + 48 * HOUR,
                            member: { turbo: { mode: 'classic', state: 'TIMER', time_to_open: NOW_SEC + 24 * HOUR } },
                        },
                    ],
                })),
            });

            const res = await runJoinPass('tok', NOW_MS, deps, {
                join: 0,
                fill: 0,
                turbo: 1,
                boost: 0,
                vote: 0,
                turboRequirements: [{ remaining: 1, expiresAtSec: NOW_SEC + 3 * HOUR }],
            });

            expect(res.results).toEqual([
                { id: 2, status: 'joined' },
                { id: 1, status: 'skipped:too-early' },
            ]);
            expect(deps.submitToChallenge).toHaveBeenCalledWith(2, ['imgA'], 'tok');
        });

        test('only turbos winnable before the mission deadline cover its remaining win', async () => {
            withJoinEarly(true);
            const deadline = NOW_SEC + 3 * HOUR;
            const cases = [
                { name: 'free now', turbo: { mode: 'classic', state: 'FREE' }, close: NOW_SEC + 48 * HOUR, joins: 0 },
                {
                    name: 'playing now',
                    turbo: { mode: 'classic', state: 'IN_PROGRESS' },
                    close: NOW_SEC + 48 * HOUR,
                    joins: 0,
                },
                {
                    name: 'timer opens in time',
                    turbo: { mode: 'classic', state: 'TIMER', time_to_open: NOW_SEC + HOUR },
                    close: NOW_SEC + 48 * HOUR,
                    joins: 0,
                },
                {
                    name: 'timer opens at deadline',
                    turbo: { mode: 'classic', state: 'TIMER', time_to_open: deadline },
                    close: NOW_SEC + 48 * HOUR,
                    joins: 1,
                },
                {
                    name: 'timer opens after close',
                    turbo: { mode: 'classic', state: 'TIMER', time_to_open: NOW_SEC + HOUR },
                    close: NOW_SEC + 30 * 60,
                    joins: 1,
                },
                {
                    name: 'timer has no open time',
                    turbo: { mode: 'classic', state: 'TIMER' },
                    close: NOW_SEC + 48 * HOUR,
                    joins: 1,
                },
                {
                    name: 'timer has invalid open time',
                    turbo: { mode: 'classic', state: 'TIMER', time_to_open: 0 },
                    close: NOW_SEC + 48 * HOUR,
                    joins: 1,
                },
                {
                    name: 'challenge already closed',
                    turbo: { mode: 'classic', state: 'FREE' },
                    close: NOW_SEC - 1,
                    joins: 1,
                },
                {
                    name: 'challenge close time missing',
                    turbo: { mode: 'classic', state: 'FREE' },
                    close: undefined,
                    joins: 1,
                },
            ];
            for (const { name, turbo, close, joins } of cases) {
                const deps = makeDeps({
                    getMemberChallenges: openList([far(1)]),
                    getActiveChallenges: double<'getActiveChallenges'>(async () => ({
                        challenges: [{ id: 100, close_time: close, member: { turbo } }],
                    })),
                });
                const res = await runJoinPass('tok', NOW_MS, deps, {
                    join: 0,
                    fill: 0,
                    turbo: 1,
                    boost: 0,
                    vote: 0,
                    turboRequirements: [{ remaining: 1, expiresAtSec: deadline }],
                });
                expect({ name, joined: res.joined }).toEqual({ name, joined: joins });
            }
        });

        test('multiple turbo missions use each deadline with its own remaining wins', async () => {
            withJoinEarly(true);
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinWithinHoursOfEnd' ? 1 : k === 'missionJoinEarly' ? true : DEFAULT_SETTINGS[k],
            );
            const deps = makeDeps({
                getMemberChallenges: openList([
                    far(1),
                    { ...far(2), close_time: NOW_SEC + 2 * HOUR },
                    far(3),
                    far(4),
                    far(5),
                ]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({
                    challenges: [1, 2, 3, 4].map((id) => ({
                        id: 100 + id,
                        close_time: NOW_SEC + 48 * HOUR,
                        member: { turbo: { mode: 'classic', state: 'TIMER', time_to_open: NOW_SEC + 3 * HOUR } },
                    })),
                })),
            });

            const res = await runJoinPass('tok', NOW_MS, deps, {
                join: 0,
                fill: 0,
                turbo: 4,
                boost: 0,
                vote: 0,
                turboRequirements: [
                    { remaining: 1, expiresAtSec: NOW_SEC + 2 * HOUR },
                    { remaining: 4, expiresAtSec: NOW_SEC + 24 * HOUR },
                ],
            });

            expect(res.results).toEqual([
                { id: 2, status: 'joined' },
                { id: 1, status: 'skipped:too-early' },
                { id: 3, status: 'skipped:too-early' },
                { id: 4, status: 'skipped:too-early' },
                { id: 5, status: 'skipped:too-early' },
            ]);
            expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
        });

        test('a marked challenge counts as a pending turbo, so it alone does not drive the early join', async () => {
            withJoinEarly(true);
            const deps = makeDeps({
                getMemberChallenges: openList([far(1)]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({
                    challenges: [
                        // Without the mark this TIMER-without-open-time would hold no turbo (joins: 1).
                        { id: 100, dataIssues: ['close_time'], member: { turbo: { state: 'TIMER', mode: 'classic' } } },
                    ],
                })),
            });
            const res = await runJoinPass('tok', NOW_MS, deps, {
                join: 0,
                fill: 0,
                turbo: 1,
                boost: 0,
                vote: 0,
                turboRequirements: [{ remaining: 1, expiresAtSec: NOW_SEC + 3 * HOUR }],
            });
            expect(res.joined).toBe(0);
        });

        test('a read that dropped elements joins nothing early: the pending count could be short', async () => {
            withJoinEarly(true);
            const deps = makeDeps({
                getMemberChallenges: openList([far(1)]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({
                    challenges: [],
                    pruneUnsafe: true,
                })),
            });
            const res = await runJoinPass('tok', NOW_MS, deps, {
                join: 0,
                fill: 0,
                turbo: 1,
                boost: 0,
                vote: 0,
                turboRequirements: [{ remaining: 1, expiresAtSec: NOW_SEC + 3 * HOUR }],
            });
            expect(res.joined).toBe(0);
        });

        test('a challenge joined for a turbo mission stops the next cycle joining another for it', async () => {
            withJoinEarly(true);
            const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
            const first = await runJoinPass('tok', NOW_MS, farDeps([]), missions);
            expect(statuses(first)).toEqual(['joined', 'skipped:too-early', 'skipped:too-early']);
            // Next cycle: the new challenge's turbo is on its timer, the mission still needs 1.
            const second = await runJoinPass('tok', NOW_MS, farDeps(['TIMER']), missions);
            expect(statuses(second)).toEqual(['skipped:too-early', 'skipped:too-early', 'skipped:too-early']);
        });

        test('a joined challenge without turbo data holds no turbo to win', async () => {
            withJoinEarly(true);
            const deps = makeDeps({
                getMemberChallenges: openList([far(1), far(2)]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({
                    challenges: [null, { id: 1 }, { id: 2, member: {} }, { id: 3, member: { turbo: {} } }],
                })),
            });
            const res = await runJoinPass('tok', NOW_MS, deps, { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['joined', 'skipped:too-early']);
        });

        test('an unreadable active list, or none to read, never joins early for turbo', async () => {
            withJoinEarly(true);
            const failed = makeDeps({
                getMemberChallenges: openList([far(1)]),
                getActiveChallenges: double<'getActiveChallenges'>(async () => ({ challenges: [], fetchFailed: true })),
            });
            const none = makeDeps({ getMemberChallenges: openList([far(1)]) });
            for (const deps of [failed, none]) {
                const res = await runJoinPass('tok', NOW_MS, deps, { join: 0, fill: 0, turbo: 2, boost: 0, vote: 0 });
                expect(statuses(res)).toEqual(['skipped:too-early']);
            }
        });

        test("a turbo mission's shortfall sets how many join early", async () => {
            withJoinEarly(true);
            const res = await runJoinPass('tok', NOW_MS, farDeps(), { join: 0, fill: 0, turbo: 2, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['joined', 'joined', 'skipped:too-early']);
        });

        test('keeps the window while the setting is off, even with a turbo mission needing joins', async () => {
            withJoinEarly(false);
            const res = await runJoinPass('tok', NOW_MS, farDeps(), { join: 0, fill: 0, turbo: 2, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['skipped:too-early', 'skipped:too-early', 'skipped:too-early']);
            expect(notCompletableNotices()).toEqual([]);
        });

        test('without a mission read (none followed or unreadable) the window stays', async () => {
            withJoinEarly(true);
            const res = await runJoinPass('tok', NOW_MS, farDeps());
            expect(statuses(res)).toEqual(['skipped:too-early', 'skipped:too-early', 'skipped:too-early']);
            expect(notCompletableNotices()).toEqual([]);
        });

        test('a met mission leaves the window in place', async () => {
            withJoinEarly(true);
            const res = await runJoinPass('tok', NOW_MS, farDeps(), { join: 0, fill: 0, turbo: 0, boost: 0, vote: 0 });
            expect(statuses(res)).toEqual(['skipped:too-early', 'skipped:too-early', 'skipped:too-early']);
            expect(earlyNotices()).toEqual([]);
        });
    });

    test('deferral is per-cycle: the same candidate joins on a later pass', async () => {
        withWindow(24);
        const closeTime = NOW_SEC + 30 * HOUR;
        const candidate = { id: 1, join_coins: 0, type: 'flash', title: 'Later', close_time: closeTime };
        const deps = makeDeps({ getMemberChallenges: openList([candidate]) });

        const early = await runJoinPass('tok', NOW_MS, deps);
        expect(early.results[0].status).toBe('skipped:too-early');

        // Ten hours later the same candidate is now 20h from closing.
        const later = await runJoinPass('tok', NOW_MS + 10 * HOUR * 1000, deps);
        expect(later.joined).toBe(1);
    });

    test('a per-title inline window overrides the global one', async () => {
        // Global says "join on sight"; the rule for this title says "only in the
        // last 24h" — the title must still be deferred.
        withWindow(0);
        rulesGiveGroup((target) => (titleOf(target) === 'abc' ? { autoJoinWithinHoursOfEnd: 24 } : null));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'abc', close_time: NOW_SEC + 48 * HOUR },
                { id: 2, join_coins: 0, type: 'flash', title: 'other', close_time: NOW_SEC + 48 * HOUR },
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results[0].status).toBe('skipped:too-early');
        expect(res.results[1].status).toBe('joined');
    });

    test('a window of 0 keeps the historical join-on-sight behavior', async () => {
        withWindow(0);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Far', close_time: NOW_SEC + 90 * 86400 },
            ]),
        });
        expect((await runJoinPass('tok', NOW_MS, deps)).joined).toBe(1);
    });

    test('a candidate with no close_time joins normally when no window is set', async () => {
        withWindow(0);
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash', title: 'NoTime' }]),
        });
        expect((await runJoinPass('tok', NOW_MS, deps)).joined).toBe(1);
    });

    test('fail-closed: a missing close_time is deferred, not joined, while a window is set', async () => {
        withWindow(24);
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash', title: 'NoTime' }]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(0);
        expect(res.results[0].status).toBe('skipped:close-time-unknown');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('the missing-close_time diagnostic logs the payload shape once per pass', async () => {
        withWindow(24);
        const logger: LoggerMock = invalid(require('../../src/ts/core/logger'));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'A' },
                { id: 2, join_coins: 0, type: 'flash', title: 'B' },
            ]),
        });
        await runJoinPass('tok', NOW_MS, deps);
        const warnings = logger
            .withCategory()
            .warning.mock.calls.filter(([msg]) => String(msg).includes('no readable close_time'));
        expect(warnings).toHaveLength(1);
        // The message must name the fields actually present, so one real run
        // reveals whether the upstream payload carries close_time at all.
        expect(warnings[0][0]).toContain('id, join_coins, type, title');
    });

    test('an already-closed candidate in the open list is refused', async () => {
        withWindow(24);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Dead', close_time: NOW_SEC - 60 },
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results[0].status).toBe('skipped:already-closed');
    });

    test('the window also defers a paid candidate before any unlock', async () => {
        withWindow(24);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 100, type: 'flash', title: 'PaidFar', close_time: NOW_SEC + 48 * HOUR },
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results[0].status).toBe('skipped:too-early');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('the manual single-join path ignores the window entirely', async () => {
        withWindow(24);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 7, join_coins: 0, type: 'flash', title: 'Far', close_time: NOW_SEC + 48 * HOUR },
            ]),
        });
        const res = await joinChallengeSingle(7, 'tok', deps, { spendCoins: false });
        expect(res.status).toBe('joined');
    });
});

/**
 * The three join-timing keys resolve as ONE group (resolveRuleSettingGroup in
 * settings/titleRules.ts): the first rule source that sets any of them supplies
 * all three, a key its source does not set counts as 0, and the global timing
 * values are ignored while a group is in force. The mock stands in for that
 * read — these tests pin what the join CONFIG does with the group; the
 * facade's own winner-picking (rule order, inline before profile) is covered in
 * the settings tests.
 */
describe('join timing as one group', () => {
    const HOUR = 3600;
    const NOW_MS = 1_700_000_000_000;
    const NOW_SEC = NOW_MS / 1000;
    const configFor = (challenge: Partial<Challenge>) =>
        resolveCandidateConfig(
            invalid<Challenge>({ id: 1, join_coins: 0, type: 'flash', title: 'Ruled', ...challenge }),
            false,
        );

    test('a global after-start does not beat a rule percent: a group in force omits what its source does not set', () => {
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinAfterHoursFromStart' ? 100 : DEFAULT_SETTINGS[k],
        );
        rulesGiveGroup((target) => (titleOf(target) === 'Ruled' ? { autoJoinAfterPercentElapsed: 50 } : null));
        const cfg = configFor({});
        expect(cfg.joinAfterPercentElapsed).toBe(50);
        // The group's source set no after-start, so it reads 0 — NOT the global 100.
        expect(cfg.joinAfterSecFromStart).toBe(0);
        expect(cfg.joinWithinSec).toBe(0);
        // A candidate no rule matches keeps the global values in force.
        expect(configFor({ title: 'Untouched' }).joinAfterSecFromStart).toBe(100 * HOUR);
    });

    test('a lower rule after-start does not beat a higher rule percent: the group stops the per-key rule reads', () => {
        // Read per key, the cascade would hand after-start to the lower rule;
        // with the group in force the absent key reads 0 instead.
        rulesGive(() => ({ autoJoinAfterHoursFromStart: 2 }));
        rulesGiveGroup(() => ({ autoJoinAfterPercentElapsed: 90 }));
        const cfg = configFor({});
        expect(cfg.joinAfterPercentElapsed).toBe(90);
        expect(cfg.joinAfterSecFromStart).toBe(0);
    });

    test('a rule 0 on one key takes the group over a global window on another key — and joins now', async () => {
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinWithinHoursOfEnd' ? 24 : DEFAULT_SETTINGS[k],
        );
        rulesGiveGroup((target) => (titleOf(target) === 'Ruled' ? { autoJoinAfterPercentElapsed: 0 } : null));
        const cfg = configFor({});
        // The explicit 0 counts as set, and the absent keys read 0 — the global
        // 24h window never applies.
        expect(cfg.joinWithinSec).toBe(0);
        expect(cfg.joinAfterSecFromStart).toBe(0);
        expect(cfg.joinAfterPercentElapsed).toBe(0);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Ruled', close_time: NOW_SEC + 48 * HOUR },
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results).toEqual([{ id: 1, status: 'joined' }]);
    });

    test('a rule with all timing blank leaves the global window in force', async () => {
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinWithinHoursOfEnd' ? 24 : DEFAULT_SETTINGS[k],
        );
        // No source sets any timing key → the group read returns null.
        rulesGiveGroup(() => null);
        expect(configFor({}).joinWithinSec).toBe(24 * HOUR);
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Ruled', close_time: NOW_SEC + 48 * HOUR },
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results).toEqual([{ id: 1, status: 'skipped:too-early' }]);
    });

    test('a profile-set timing key reaches the config through the group read', () => {
        // The mock hands back the group a profile-sourced key produces; how the
        // facade weighs inline against profile is covered upstream.
        rulesGiveGroup(() => ({ autoJoinAfterHoursFromStart: 2 }));
        expect(configFor({}).joinAfterSecFromStart).toBe(2 * HOUR);
    });

    test("a rule's inline percent beats the same rule's profile after-start: the profile timing is dropped", () => {
        // The group carries ONLY the winner's keys — the inline percent — so a
        // profile after-start behind the same rule reads 0, never rides along.
        rulesGiveGroup(() => ({ autoJoinAfterPercentElapsed: 90 }));
        const cfg = configFor({});
        expect(cfg.joinAfterPercentElapsed).toBe(90);
        expect(cfg.joinAfterSecFromStart).toBe(0);
    });
});

/**
 * The after-start window end-to-end through the pass: the deferral and its
 * lift for the active missions, and the once-per-pass clamp note for a value
 * at or beyond the challenge's own length.
 */
describe('runJoinPass — hours from start', () => {
    const HOUR = 3600;
    const NOW_MS = 1_700_000_000_000;
    const NOW_SEC = NOW_MS / 1000;
    const START = NOW_SEC - 24 * HOUR;
    // A 48h challenge, 24h of which have run.
    const candidate = (id: number) => ({
        id,
        join_coins: 0,
        type: 'flash',
        title: `Aged ${id}`,
        start_time: START,
        close_time: NOW_SEC + 24 * HOUR,
    });
    const withAfterStart = (hours: number) =>
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinAfterHoursFromStart' ? hours : DEFAULT_SETTINGS[k],
        );
    const clampNotes = () =>
        invalid<LoggerMock>(require('../../src/ts/core/logger'))
            .withCategory()
            .info.mock.calls.map(([msg]) => msg)
            .filter((msg) => msg.includes('join-after-start time reaches past 99%'));

    test('defers until the offset has run since start_time, then joins', async () => {
        withAfterStart(30);
        const deps = makeDeps({ getMemberChallenges: openList([candidate(1)]) });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results).toEqual([{ id: 1, status: 'skipped:too-early' }]);
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        // 24h of the 48h run is short of the 30h offset — no clamp, no note.
        expect(clampNotes()).toEqual([]);

        const later = makeDeps({ getMemberChallenges: openList([candidate(1)]) });
        const joined = await runJoinPass('tok', NOW_MS + 7 * HOUR * 1000, later);
        expect(joined.results).toEqual([{ id: 1, status: 'joined' }]);
    });

    test('an active join mission lifts the deferral — and the clamp note stays quiet in early-join mode', async () => {
        // 100h would clamp on this challenge, but the window is lifted wholesale.
        settings.getEffectiveSetting.mockImplementation((k) => {
            const map: Record<string, unknown> = {
                ...DEFAULT_SETTINGS,
                autoJoinAfterHoursFromStart: 100,
                missionJoinEarly: true,
            };
            return map[k];
        });
        const deps = makeDeps({
            getMemberChallenges: openList([candidate(1)]),
            getActiveChallenges: double<'getActiveChallenges'>(async () => ({ challenges: [] })),
        });
        const res = await runJoinPass('tok', NOW_MS, deps, { join: 1, fill: 0, turbo: 0, boost: 0, vote: 0 });
        expect(res.results).toEqual([{ id: 1, status: 'joined' }]);
        expect(clampNotes()).toEqual([]);
    });

    test('a clamped offset is noted once per pass, naming the first clamped challenge', async () => {
        withAfterStart(100);
        // The first candidate runs 120h, so the 100h offset fits it and clamps
        // nothing; the 48h second is the one the clamp governs, and the one the
        // note names. The 48h third proves the latch: its own clamp fires but
        // the second note is suppressed.
        const long = {
            id: 1,
            join_coins: 0,
            type: 'flash',
            title: 'Aged 1',
            start_time: NOW_SEC - 60 * HOUR,
            close_time: NOW_SEC + 60 * HOUR,
        };
        const deps = makeDeps({ getMemberChallenges: openList([long, candidate(2), candidate(3)]) });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results).toEqual([
            { id: 1, status: 'skipped:too-early' },
            { id: 2, status: 'skipped:too-early' },
            { id: 3, status: 'skipped:too-early' },
        ]);
        expect(clampNotes()).toEqual([
            "challenge 2: the join-after-start time reaches past 99% of the challenge's length, so it is joined at 99% elapsed",
        ]);
    });

    test('a candidate the scope checks refuse names no clamp note, whatever the offset', async () => {
        // 100h would clamp on this challenge, but the type refusal comes before
        // the window: the clamp never governed this candidate.
        settings.getEffectiveSetting.mockImplementation((k) => {
            const map: Record<string, unknown> = {
                ...DEFAULT_SETTINGS,
                autoJoinAfterHoursFromStart: 100,
                autoJoinExcludeTypes: 'flash',
            };
            return map[k];
        });
        const deps = makeDeps({ getMemberChallenges: openList([candidate(1)]) });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.results).toEqual([{ id: 1, status: 'skipped:excluded-type' }]);
        expect(clampNotes()).toEqual([]);
    });
});

describe('runJoinPass — inline rule arming', () => {
    test('master off but an inline autoJoin:true rule arms the pass', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockReturnValue([{ title: 'Joinable', autoJoin: true }]);
        rulesGive((t) => (titleOf(t) === 'Joinable' ? { autoJoin: true } : {}));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Joinable' },
                { id: 2, join_coins: 0, type: 'flash', title: 'Other' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.ran).toBe(true);
        expect(res.results[0].status).toBe('joined');
        expect(res.results[1].status).toBe('skipped:autojoin-off');
    });

    test('an inline autoJoin:false is not rescued by a profile that says true', async () => {
        settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        settings.getTitleRules.mockReturnValue([{ title: 'X', profile: 'p', autoJoin: false }]);
        settings.getChallengeProfiles.mockReturnValue({ p: { autoJoin: true } });
        rulesGive(() => ({ autoJoin: false }));
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash', title: 'X' }]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.ran).toBe(false);
        expect(deps.getMemberChallenges).not.toHaveBeenCalled();
    });

    test('a rule opt-in bypasses an excluded type', async () => {
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinExcludeTypes' ? 'flash' : DEFAULT_SETTINGS[k],
        );
        rulesGive((t) => (titleOf(t) === 'Wanted' ? { autoJoin: true } : {}));
        settings.hasRuleJoinOptIn.mockImplementation((t) => titleOf(t) === 'Wanted');
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 1, join_coins: 0, type: 'flash', title: 'Wanted' },
                { id: 2, join_coins: 0, type: 'flash', title: 'Unwanted' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results[0].status).toBe('joined');
        expect(res.results[1].status).toBe('skipped:excluded-type');
    });

    test('a window-only rule does NOT bypass an excluded type (it says when, not whether)', async () => {
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinExcludeTypes' ? 'flash' : DEFAULT_SETTINGS[k],
        );
        rulesGiveGroup(() => ({ autoJoinWithinHoursOfEnd: 24 }));
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash', title: 'Timed' }]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results[0].status).toBe('skipped:excluded-type');
    });
});

/**
 * Challenge-tag rules through the whole pass: the global filters, and a rule
 * keyed on the candidate's own tags rather than its title.
 */
describe('runJoinPass — challenge tags', () => {
    const candidates = () => [
        { id: 1, join_coins: 0, type: 'default', title: 'Going Viral', tags: ['Turbo'] },
        { id: 2, join_coins: 0, type: 'exhibition', title: 'My Best Shot', tags: ['Exhibition', 'Comm'] },
    ];

    test('a global require-list narrows to challenges carrying the tag', async () => {
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinChallengeTags' ? 'exhibition' : DEFAULT_SETTINGS[k],
        );
        const deps = makeDeps({ getMemberChallenges: double<'getMemberChallenges'>(async () => candidates()) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results[0].status).toBe('skipped:tag-out-of-scope');
        expect(res.results[1].status).toBe('joined');
    });

    test('a global exclude-list vetoes', async () => {
        settings.getEffectiveSetting.mockImplementation((k) =>
            k === 'autoJoinExcludeChallengeTags' ? 'comm' : DEFAULT_SETTINGS[k],
        );
        const deps = makeDeps({ getMemberChallenges: double<'getMemberChallenges'>(async () => candidates()) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results[0].status).toBe('joined');
        expect(res.results[1].status).toBe('skipped:excluded-tag');
    });

    test('the candidate object (not just its title) reaches the rule lookup', async () => {
        // A tag-keyed rule has no title to match on, so this only passes if the
        // pass hands the whole candidate to the facade.
        const seen: RuleMatchChallenge[] = [];
        settings.resolveRuleSetting.mockImplementation((key, target) => {
            seen.push(invalid(target));
            return null;
        });
        const deps = makeDeps({ getMemberChallenges: double<'getMemberChallenges'>(async () => candidates()) });
        await runJoinPass('tok', Date.now(), deps);
        expect(seen.some((t) => Array.isArray(t?.tags) && t.tags.includes('Turbo'))).toBe(true);
    });

    test('a tag-keyed rule can set the join window for every challenge carrying that tag', async () => {
        const HOUR = 3600;
        const nowMs = 1_700_000_000_000;
        const nowSec = nowMs / 1000;
        rulesGiveGroup((target) =>
            (target?.tags || []).includes('Exhibition') ? { autoJoinWithinHoursOfEnd: 24 } : null,
        );
        const deps = makeDeps({
            getMemberChallenges: openList([
                // Tagged Exhibition and far from closing -> deferred by the rule.
                {
                    id: 2,
                    join_coins: 0,
                    type: 'exhibition',
                    title: 'My Best Shot',
                    tags: ['Exhibition'],
                    close_time: nowSec + 200 * HOUR,
                },
                // Not tagged Exhibition -> no window -> joins on sight.
                {
                    id: 1,
                    join_coins: 0,
                    type: 'default',
                    title: 'Going Viral',
                    tags: ['Turbo'],
                    close_time: nowSec + 200 * HOUR,
                },
            ]),
        });
        const res = await runJoinPass('tok', nowMs, deps);
        expect(res.results[0].status).toBe('skipped:too-early');
        expect(res.results[1].status).toBe('joined');
    });
});

describe('joinChallengeSingle — manual', () => {
    test('paid without spendCoins → needs-confirm, no spend', async () => {
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 2, join_coins: 100, type: 'flash' }]),
        });
        const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: false });
        expect(res).toMatchObject({ status: 'needs-confirm', cost: 100 });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('unavailable when not in the open list', async () => {
        const deps = makeDeps({ getMemberChallenges: openList([]) });
        const res = await joinChallengeSingle(999, 'tok', deps, { spendCoins: true });
        expect(res.status).toBe('unavailable');
    });

    test('paid with spendCoins joins after affordability check', async () => {
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 2, join_coins: 100, type: 'flash' }]),
            getBankroll: balance({ coins: 500 }),
        });
        const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
        expect(res.status).toBe('joined');
        expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
    });

    describe('expectedCost — consent covers the price the user was shown', () => {
        const priced = (join_coins: number) =>
            makeDeps({
                getMemberChallenges: openList([{ id: 2, join_coins, type: 'flash' }]),
                getBankroll: balance({ coins: 500 }),
            });
        const untouched = (deps: ReturnType<typeof makeDeps>) =>
            [deps.getBankroll, deps.coinsUnlock, deps.submitToChallenge].every(
                (fn) => jest.mocked(fn).mock.calls.length === 0,
            );

        test.each([[100], [150], [100.5]])(
            'a live cost of 100 within the confirmed %p is joined',
            async (expectedCost) => {
                const deps = priced(100);
                const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true, expectedCost });
                expect(res).toMatchObject({ status: 'joined', cost: 100 });
                expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
            },
        );

        test.each([[99], [0], [99.99]])(
            'a live cost of 100 above the confirmed %p needs a new confirmation, with the live cost, and unlocks nothing',
            async (expectedCost) => {
                const deps = priced(100);
                expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true, expectedCost })).toEqual({
                    status: 'needs-confirm',
                    challengeId: 2,
                    cost: 100,
                });
                expect(untouched(deps)).toBe(true);
            },
        );

        test('without it the current cost is accepted, as ever', async () => {
            const deps = priced(300);
            expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe('joined');
        });

        test.each([[undefined], [100]])(
            'a price that rises during the photo pick (confirmed %p) is not spent on',
            async (expectedCost) => {
                const reads = [
                    [{ id: 2, join_coins: 100, type: 'flash' }],
                    [{ id: 2, join_coins: 150, type: 'flash' }],
                ];
                let read = 0;
                const deps = makeDeps({
                    getMemberChallenges: double<'getMemberChallenges'>(async () => reads[Math.min(read++, 1)] as never),
                    getBankroll: balance({ coins: 500 }),
                });
                const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true, expectedCost });
                // Asked again at the new price, which is what Discover and the CLI word as a price change.
                expect(res).toEqual({ status: 'needs-confirm', challengeId: 2, cost: 150 });
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                expect(deps.submitToChallenge).not.toHaveBeenCalled();
            },
        );

        test('a price that cannot be read again during the pick is a plain failure, not a price to confirm', async () => {
            let read = 0;
            const deps = makeDeps({
                getMemberChallenges: double<'getMemberChallenges'>(async () =>
                    read++ === 0 ? [{ id: 2, join_coins: 100, type: 'flash' }] : [],
                ),
                getBankroll: balance({ coins: 500 }),
            });
            expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toMatchObject({
                status: 'failed-no-charge',
                cost: 100,
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
        });

        describe('a retry after coins were charged and the submit failed (an unlock marker is left)', () => {
            const MARKED = JSON.stringify({ '2': { unlockedAt: RECENT } });
            const retrying = (marker: string | null, over: NonNullable<Parameters<typeof makeDeps>[0]> = {}) => {
                const deps = makeDeps({
                    getMemberChallenges: openList([{ id: 2, join_coins: 100, type: 'flash' }]),
                    getBankroll: balance({ coins: 500 }),
                    joinStateStore: { readRaw: () => marker, writeRaw: jest.fn() },
                    ...over,
                });
                return deps;
            };

            test('only submits: a price that rose since the charge is not asked about again', async () => {
                const deps = retrying(MARKED);
                const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true, expectedCost: 40 });
                expect(res).toMatchObject({ status: 'joined', cost: 100 });
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
                expect(deps.getBankroll).not.toHaveBeenCalled();
            });

            test('only submits with a balance too low to pay the cost again', async () => {
                const deps = retrying(MARKED, { getBankroll: balance({ coins: 3 }) });
                const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true, expectedCost: 100 });
                expect(res.status).toBe('joined');
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
            });

            test('a balance that cannot be read does not stop it either', async () => {
                const deps = retrying(MARKED, { getBankroll: double<'getBankroll'>(async () => null) });
                expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe('joined');
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
            });

            test('a submit that fails again is reported as pending, still without a second charge', async () => {
                const deps = retrying(MARKED, {
                    submitToChallenge: double<'submitToChallenge'>(async () => ({ ok: false, raw: null })),
                });
                const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
                expect(res.status).toBe('charged-pending-submit');
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
            });

            test('without the marker nothing changes: a risen price needs consent, and a low balance is refused', async () => {
                const risen = retrying(null);
                expect(await joinChallengeSingle(2, 'tok', risen, { spendCoins: true, expectedCost: 40 })).toEqual({
                    status: 'needs-confirm',
                    challengeId: 2,
                    cost: 100,
                });
                expect(risen.coinsUnlock).not.toHaveBeenCalled();
                const poor = retrying(null, { getBankroll: balance({ coins: 3 }) });
                expect((await joinChallengeSingle(2, 'tok', poor, { spendCoins: true })).status).toBe(
                    'skipped-unaffordable',
                );
            });

            test('a marker for another challenge does not count', async () => {
                const deps = retrying(JSON.stringify({ '9': { unlockedAt: RECENT } }));
                expect((await joinChallengeSingle(2, 'tok', deps, { expectedCost: 40, spendCoins: true })).status).toBe(
                    'needs-confirm',
                );
            });

            test('an unreadable marker file reads as no marker: the gates stay, and nothing is spent', async () => {
                const corrupt = retrying('{ not json');
                expect(
                    (await joinChallengeSingle(2, 'tok', corrupt, { spendCoins: true, expectedCost: 40 })).status,
                ).toBe('needs-confirm');
                const unreadable = retrying(null, {
                    joinStateStore: {
                        readRaw: () => {
                            throw new Error('disk');
                        },
                        writeRaw: jest.fn(),
                    },
                });
                expect(
                    (await joinChallengeSingle(2, 'tok', unreadable, { spendCoins: true, expectedCost: 40 })).status,
                ).toBe('needs-confirm');
                expect(corrupt.coinsUnlock).not.toHaveBeenCalled();
                expect(unreadable.coinsUnlock).not.toHaveBeenCalled();
            });

            test('a free challenge never looks at the marker on its own: only the join itself reads it, and never clears it', async () => {
                const writeRaw = jest.fn();
                const readRaw = jest.fn(() => MARKED);
                const deps = makeDeps({
                    getMemberChallenges: openList([{ id: 2, join_coins: 0, type: 'flash' }]),
                    joinStateStore: { readRaw, writeRaw },
                });
                expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: false })).status).toBe('joined');
                // The join reads once, to know whether coins were spent, and the pruning of old claims reads twice
                // (a look, then the rewrite of what it drops); a free join spent none and removes nothing.
                expect(readRaw).toHaveBeenCalledTimes(3);
                expect(writeRaw).not.toHaveBeenCalled();
            });

            test('without spendCoins (the CLI first call, the Discover ask) it submits at once, with nothing to ask or pay', async () => {
                const deps = retrying(MARKED);
                const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: false });
                expect(res).toMatchObject({ status: 'joined', cost: 100 });
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                expect(deps.getBankroll).not.toHaveBeenCalled();
                expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
            });

            describe('the marker is read twice: by the caller, then by the join', () => {
                const flaky = (second: () => string | null) => {
                    const readRaw = jest.fn<string | null, []>().mockReturnValueOnce(MARKED).mockImplementation(second);
                    return { readRaw, deps: retrying(null, { joinStateStore: { readRaw, writeRaw: jest.fn() } }) };
                };

                test('another process cleared it in between: nothing is unlocked, no charge nobody agreed to', async () => {
                    const { readRaw, deps } = flaky(() => null);
                    const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true, expectedCost: 40 });
                    expect(res.status).toBe('failed-no-charge');
                    // The caller's read, the join's own, and the one look of the pruning that follows.
                    expect(readRaw).toHaveBeenCalledTimes(3);
                    expect(deps.coinsUnlock).not.toHaveBeenCalled();
                    expect(deps.submitToChallenge).not.toHaveBeenCalled();
                });

                test('the file became unreadable in between: the same', async () => {
                    const { readRaw, deps } = flaky(() => {
                        throw new Error('disk');
                    });
                    expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe(
                        'failed-no-charge',
                    );
                    expect(deps.coinsUnlock).not.toHaveBeenCalled();
                    // Two reads: the caller's, and the join's own, which is the one that stopped it (a first read
                    // that failed would never have got that far), and the photo was never even looked for. The third is the
                    // one look of the pruning that follows.
                    expect(readRaw).toHaveBeenCalledTimes(3);
                    expect(photoPicker.finalizePick).not.toHaveBeenCalled();
                    expect(deps.submitToChallenge).not.toHaveBeenCalled();
                });

                test('a join that was not a submit-only retry is unchanged: a missing marker means unlock, as ever', async () => {
                    const deps = retrying(null);
                    const res = await performJoin(invalid({ id: 2 }), 'tok', deps, 100);
                    expect(res.status).toBe('joined');
                    expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
                });
            });

            describe('no eligible photo to submit', () => {
                test('coins already spent: reported as pending, not "no coins were charged", and the marker stays', async () => {
                    photoPicker.finalizePick.mockReturnValue([]);
                    const writeRaw = jest.fn();
                    const deps = retrying(MARKED, { joinStateStore: { readRaw: () => MARKED, writeRaw } });
                    const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
                    expect(res).toMatchObject({ status: 'charged-pending-submit', cost: 100, reason: 'no-photo' });
                    expect(deps.submitToChallenge).not.toHaveBeenCalled();
                    expect(deps.coinsUnlock).not.toHaveBeenCalled();
                    expect(writeRaw).not.toHaveBeenCalled();
                });

                test('nothing spent yet: still "no eligible photo"', async () => {
                    photoPicker.finalizePick.mockReturnValue([]);
                    const deps = retrying(null);
                    expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe(
                        'skipped-no-photo',
                    );
                });

                test('a free join with a stray marker is not turned into a charge that never happened', async () => {
                    photoPicker.finalizePick.mockReturnValue([]);
                    const deps = makeDeps({ joinStateStore: { readRaw: () => MARKED, writeRaw: jest.fn() } });
                    expect((await performJoin(invalid({ id: 2 }), 'tok', deps, 0)).status).toBe('skipped-no-photo');
                });
            });
        });

        test('a free challenge joins whatever was confirmed, and one that turned paid is not joined for free', async () => {
            expect((await joinChallengeSingle(2, 'tok', priced(0), { spendCoins: true, expectedCost: 0 })).status).toBe(
                'joined',
            );
            const turnedPaid = priced(40);
            expect(await joinChallengeSingle(2, 'tok', turnedPaid, { expectedCost: 0 })).toMatchObject({
                status: 'needs-confirm',
                cost: 40,
            });
            expect(untouched(turnedPaid)).toBe(true);
        });
    });
});

/**
 * Unlock claims are keyed by challenge id. Records written by 1.13.x were keyed
 * `<member id>:<challenge id>`; their key is read as its challenge id, so they
 * keep protecting the challenge they were paid on until the next change of the
 * claims file writes them under the id alone.
 */
describe('unlock claims', () => {
    const A = 'a'.repeat(32);
    const B = 'b'.repeat(32);

    const joiningAs = (store: ReturnType<typeof fileWith>, over: NonNullable<Parameters<typeof makeDeps>[0]> = {}) =>
        makeDeps({
            getMemberChallenges: openList([{ id: 2, join_coins: 100, type: 'flash' }]),
            getBankroll: balance({ coins: 500 }),
            joinStateStore: store,
            ...over,
        });

    test('a claims file with <member id>:<challenge id> keys still blocks a second unlock', async () => {
        const store = fileWith({ [`${A}:2`]: { unlockedAt: RECENT } });
        const deps = joiningAs(store, { getBankroll: balance({ coins: 3 }) });
        expect((await runJoinPass('tok', Date.now(), deps)).results).toEqual([{ id: 2, status: 'joined' }]);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
        // The join settled the claim it used: it is the normalized one now.
        expect(store.read()).toEqual({ '2': JOINED });
    });

    test('a join of such a claim marks it joined under the normalized key', async () => {
        const store = fileWith({ [`${A}:2`]: { unlockedAt: RECENT } });
        const deps = joiningAs(store);
        expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe('joined');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(store.read()).toEqual({ '2': JOINED });
    });

    test('clearUnlocked removes a stored keyed record by its normalized key', async () => {
        const store = fileWith({ [`${A}:2`]: { unlockedAt: RECENT } });
        expect(await clearUnlocked(joiningAs(store), '2')).toBe('done');
        expect(store.read()).toEqual({});
    });

    test('markJoined on a claim stored under a 1.13.x key writes the normalized one', async () => {
        const store = fileWith({ [`${A}:2`]: { unlockedAt: RECENT } });
        await markJoined(joiningAs(store), '2');
        expect(store.read()).toEqual({ '2': JOINED });
    });

    test('two keyed records for one id round-trip through a change of the claims without duplicating', async () => {
        const store = fileWith({
            [`${A}:2`]: { unlockedAt: RECENT },
            [`${B}:2`]: { unlockedAt: RECENT, unconfirmed: true, coinsBefore: 5 },
        });
        await markJoined(joiningAs(store), '2');
        // The protective record was carried over, and one record stands for the challenge.
        expect(Object.keys(store.read())).toEqual(['2']);
        expect(store.read()['2']).toEqual(JOINED);
    });

    // The claims as a parse reads them, without writing anything.
    const parsedOf = (stored: Record<string, unknown>) =>
        readUnlockedState({ readRaw: () => JSON.stringify(stored), writeRaw: () => {} }).state;

    test('a claim stored under a prototype key changes nothing and does not reach the normalized map', () => {
        const parsed = readUnlockedState({
            readRaw: () => '{"__proto__":{"unlockedAt":1},"constructor":{"unlockedAt":2},"2":{"unlockedAt":3}}',
            writeRaw: () => {},
        });
        expect(parsed).toEqual({ ok: true, state: { '2': { unlockedAt: 3 } } });
        // A null-prototype map: an assignment of a stored "__proto__" key can never set its prototype.
        expect(Object.getPrototypeOf(parsed.state)).toBe(null);
    });

    test('records that collapse onto one id keep the most protective of themselves', () => {
        const unconfirmed = { unlockedAt: 1, unconfirmed: true, coinsBefore: 5 };
        const unjoined = { unlockedAt: 2 };
        const joined = { unlockedAt: 3, joinedAt: 4 };
        expect(parsedOf({ [`${A}:2`]: joined, [`${B}:2`]: unjoined, '2': unconfirmed })).toEqual({ '2': unconfirmed });
        expect(parsedOf({ [`${A}:2`]: joined, [`${B}:2`]: unjoined })).toEqual({ '2': unjoined });
        expect(parsedOf({ [`${A}:2`]: joined, [`${B}:3`]: unjoined })).toEqual({ '2': joined, '3': unjoined });
        // Equally protective records keep the first the file holds.
        expect(parsedOf({ [`${A}:2`]: { unlockedAt: 2 }, [`${B}:2`]: { unlockedAt: 9 } })).toEqual({
            '2': { unlockedAt: 2 },
        });
        // A record that is no object is as protective as a paid, unjoined one: over a joined record, under an
        // unconfirmed one.
        expect(parsedOf({ [`${A}:2`]: joined, [`${B}:2`]: 'garbage' })).toEqual({ '2': 'garbage' });
        expect(parsedOf({ [`${A}:2`]: unconfirmed, [`${B}:2`]: 'garbage' })).toEqual({ '2': unconfirmed });
    });

    test('forgetting an unconfirmed one removes it, and the file is written back without the keyed key', async () => {
        const store = fileWith({ [`${A}:2`]: { unlockedAt: RECENT, unconfirmed: true } });
        expect(await forgetUnconfirmedPayment(2, 'tok', joiningAs(store))).toEqual({
            status: 'forgotten',
            challengeId: 2,
        });
        expect(store.read()).toEqual({});
        // The keyed key is gone with the record: the next parse finds nothing, so the next join asks the price.
        expect(findClaim(store.read(), 2)).toBeNull();
        expect(await joinChallengeSingle(2, 'tok', joiningAs(store))).toEqual({
            status: 'needs-confirm',
            challengeId: 2,
            cost: 100,
        });
    });

    test('an id with a colon in it names no record: nothing is forgotten', async () => {
        const store = fileWith({
            [`${A}:123`]: { unlockedAt: RECENT },
            '2': { unlockedAt: RECENT, unconfirmed: true },
        });
        for (const crafted of ['555:123', `${A}:123`]) {
            expect((await forgetUnconfirmedPayment(crafted, 'tok', joiningAs(store))).status).toBe('nothing-to-forget');
        }
        expect(store.writeRaw).not.toHaveBeenCalled();
    });

    test("a key merely ending in the challenge id is not that challenge's", async () => {
        const store = fileWith({
            [`${A}:12`]: { unlockedAt: RECENT },
            [`${A}:22`]: { unlockedAt: RECENT },
            '12': { unlockedAt: RECENT },
        });
        const deps = joiningAs(store);
        expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true, expectedCost: 40 })).toMatchObject({
            status: 'needs-confirm',
        });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    describe('an unconfirmed payment is never settled by itself: it stands until a submit succeeds or the user forgets it', () => {
        const unconfirmed = () => ({ '2': { unlockedAt: RECENT, unconfirmed: true } });
        const asking = (
            store: ReturnType<typeof fileWith>,
            coins: number | null,
            over: NonNullable<Parameters<typeof makeDeps>[0]> = {},
        ) => joiningAs(store, { getBankroll: balance(coins === null ? null : { coins }), ...over });
        const failingSubmit = double<'submitToChallenge'>(async () => ({ ok: false, raw: null }));

        test.each([500, 450, 400, null])(
            'whatever the balance is (%s), a manual join only submits, saying the payment is unconfirmed, and the claim stays',
            async (coins) => {
                const store = fileWith(unconfirmed());
                const deps = asking(store, coins, { submitToChallenge: failingSubmit });
                const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
                expect(res).toMatchObject({ status: 'charged-pending-submit', reason: 'unconfirmed' });
                expect(store.read()).toEqual(unconfirmed());
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                expect(deps.getBankroll).not.toHaveBeenCalled();
            },
        );

        test('without consent to a price a manual join still only submits: nothing asks for a price it cannot take', async () => {
            const store = fileWith(unconfirmed());
            const deps = asking(store, 500);
            expect((await joinChallengeSingle(2, 'tok', deps)).status).toBe('joined');
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(store.read()).toEqual({ '2': JOINED });
        });

        test('with no photo to finish with, the unconfirmed payment is what the user is told, not "no photo"', async () => {
            photoPicker.finalizePick.mockReturnValue([]);
            const store = fileWith(unconfirmed());
            const deps = asking(store, 450);
            const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
            expect(res).toMatchObject({ status: 'charged-pending-submit', reason: 'unconfirmed' });
            expect(store.read()).toEqual(unconfirmed());
        });

        test('the automatic pass submits it whatever the balance and budget now say, and never unlocks', async () => {
            const store = fileWith(unconfirmed());
            const deps = asking(store, 3);
            expect((await runJoinPass('tok', Date.now(), deps)).results).toEqual([{ id: 2, status: 'joined' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.getBankroll).toHaveBeenCalledTimes(1); // the pass's own read, not a settling one
            expect(store.read()).toEqual({ '2': JOINED });
        });

        test('the automatic pass counts an unlock that got no answer against its budget and balance, without reporting it charged', async () => {
            settings.getEffectiveSetting.mockImplementation(
                (k) => ({ autoJoin: true, autoJoinMaxCoins: 150, autoJoinCycleCoinBudget: 150 })[k as string],
            );
            const store = fileWith({});
            const deps = asking(store, 500, {
                getMemberChallenges: openList([
                    { id: 2, join_coins: 100, type: 'flash' },
                    { id: 3, join_coins: 100, type: 'flash' },
                ]),
                coinsUnlock: double<'coinsUnlock'>(async () => ({ ok: false, raw: null, unclear: true })),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([
                { id: 2, status: 'charged-pending-submit' },
                { id: 3, status: 'skipped:over-cycle-budget' },
            ]);
            expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
        });

        test('the automatic pass counts an unlock that got no answer against its balance too', async () => {
            settings.getEffectiveSetting.mockImplementation(
                (k) => ({ autoJoin: true, autoJoinMaxCoins: 150, autoJoinCycleCoinBudget: 1000 })[k as string],
            );
            const store = fileWith({});
            const deps = asking(store, 150, {
                getMemberChallenges: openList([
                    { id: 2, join_coins: 100, type: 'flash' },
                    { id: 3, join_coins: 100, type: 'flash' },
                ]),
                coinsUnlock: double<'coinsUnlock'>(async () => ({ ok: false, raw: null, unclear: true })),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([
                { id: 2, status: 'charged-pending-submit' },
                { id: 3, status: 'skipped:insufficient-coins' },
            ]);
            expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
        });
    });

    describe('the claims of challenges that are no longer open are dropped', () => {
        // A claim whose join went through, old enough for the list to end it.
        const OLD = { unlockedAt: RECENT - 7 * 60 * 60 * 1000, joinedAt: RECENT - 7 * 60 * 60 * 1000 };
        // A paid claim whose submit has not landed (or whose payment is unconfirmed): the list never ends it.
        const UNJOINED = { unlockedAt: RECENT - 7 * 60 * 60 * 1000 };
        const UNCONFIRMED = { ...UNJOINED, unconfirmed: true };
        const freeOpen = (...ids: number[]) => openList(ids.map((id) => ({ id, join_coins: 0, type: 'flash' })));
        const claims = () => ({
            [`${A}:7`]: OLD, // closed: goes
            [`${A}:12`]: OLD, // still open: stays
            [`${A}:99`]: { unlockedAt: Date.now() }, // closed, but too young to tell from a list read a moment ago
            [`${A}:98`]: { unlockedAt: 'garbage' }, // no age to judge by
            [`${A}:97`]: 'not even an object', // nothing to judge by either
            [`${A}:96`]: UNJOINED, // closed on the list, but its join never landed: paid, so it stays
            [`${A}:95`]: UNCONFIRMED, // the same for a payment that got no answer
        });

        test('the automatic pass drops old joined claims of closed challenges from a successful list, and only those', async () => {
            const store = fileWith(claims());
            const deps = joiningAs(store, { getMemberChallenges: freeOpen(5, 12) });
            await runJoinPass('tok', Date.now(), deps);
            // The write carries the records it kept over under their normalized keys.
            expect(Object.keys(store.read()).sort()).toEqual(['12', '95', '96', '97', '98', '99'].sort());
        });

        test('an unconfirmed claim survives pruning', async () => {
            const claim = { unlockedAt: RECENT - 7 * 60 * 60 * 1000, unconfirmed: true, coinsBefore: 500 };
            const store = fileWith({ '2': claim });
            const deps = joiningAs(store, { getMemberChallenges: freeOpen(5) });
            await runJoinPass('tok', Date.now(), deps);
            expect(store.read()).toEqual({ '2': claim });
            expect(store.writeRaw).not.toHaveBeenCalled();
        });

        test('an unjoined claim older than the prune age, missing from one listing, still blocks a second coins_unlock', async () => {
            const claim = { unlockedAt: RECENT - 7 * 60 * 60 * 1000 };
            const store = fileWith({ '2': claim });
            // The listing read now does not hold the challenge: pruning must not take the claim at its word.
            const first = joiningAs(store, { getMemberChallenges: freeOpen(5) });
            await runJoinPass('tok', Date.now(), first);
            expect(store.read()).toEqual({ '2': claim });
            // The next listing has the challenge again: the claim is found, only the submit runs.
            const second = joiningAs(store, {
                getMemberChallenges: openList([{ id: 2, join_coins: 100, type: 'flash' }]),
                getBankroll: balance({ coins: 3 }),
            });
            expect((await runJoinPass('tok', Date.now(), second)).results).toEqual([{ id: 2, status: 'joined' }]);
            expect(second.coinsUnlock).not.toHaveBeenCalled();
            expect(store.read()).toEqual({ '2': JOINED });
        });

        test('a manual join reads the same list and drops the same claims', async () => {
            const store = fileWith(claims());
            const deps = joiningAs(store, { getMemberChallenges: freeOpen(5, 12) });
            expect((await joinChallengeSingle(5, 'tok', deps)).status).toBe('joined');
            expect(Object.keys(store.read())).not.toContain('7');
            expect(Object.keys(store.read())).toContain('12');
        });

        test('an empty list and a failed one prune nothing', async () => {
            for (const list of [openList([]), double<'getMemberChallenges'>(async () => null)]) {
                const store = fileWith(claims());
                const deps = joiningAs(store, { getMemberChallenges: list });
                await runJoinPass('tok', Date.now(), deps);
                expect(store.writeRaw).not.toHaveBeenCalled();
            }
        });

        describe('a claim older than 30 days goes when its challenge is no longer open; one still open stays', () => {
            const DAY = 24 * 60 * 60 * 1000;
            const aged = (days: number) => ({ unlockedAt: RECENT - days * DAY });

            test('aged claims of a challenge no longer open go, of an open one stay, younger ones stay', async () => {
                const store = fileWith({
                    '8': aged(31),
                    [`${A}:12`]: aged(31),
                    [`${B}:13`]: aged(29),
                    '14': aged(29),
                    [`${A}:15`]: { note: 'no age to judge by' },
                });
                const deps = joiningAs(store, { getMemberChallenges: freeOpen(5, 12) });
                await runJoinPass('tok', Date.now(), deps);
                // The claim of a challenge that is still open stays: age alone never removes it.
                expect(Object.keys(store.read()).sort()).toEqual(['12', '13', '14', '15'].sort());
            });

            test('a joined claim is as old as its join', async () => {
                const store = fileWith({
                    '7': { unlockedAt: RECENT - 7 * 60 * 60 * 1000, joinedAt: RECENT - 60_000 },
                    '8': { unlockedAt: RECENT - 7 * 60 * 60 * 1000, joinedAt: RECENT - 7 * 60 * 60 * 1000 },
                });
                const deps = joiningAs(store, { getMemberChallenges: freeOpen(5) });
                await runJoinPass('tok', Date.now(), deps);
                // Its challenge has left the list, but a process holding an older list may still be about to act on it.
                expect(Object.keys(store.read())).toEqual(['7']);
            });
        });

        test('an empty open list prunes nothing, through a manual join too', async () => {
            const store = fileWith(claims());
            const deps = joiningAs(store, { getMemberChallenges: openList([]) });
            expect((await joinChallengeSingle(7, 'tok', deps)).status).toBe('unavailable');
            expect(store.writeRaw).not.toHaveBeenCalled();
        });

        test('a file that became unreadable between the look and the rewrite is left alone', async () => {
            const reads = [JSON.stringify(claims())];
            const writeRaw = jest.fn<void, [string]>();
            const deps = joiningAs(
                invalid<ReturnType<typeof fileWith>>({
                    readRaw: () => (reads.length > 0 ? reads.shift()! : 'not json{{'),
                    writeRaw,
                }),
                { getMemberChallenges: freeOpen(5) },
            );
            // pruneClosedClaims' own look is the first read the pass makes of it (the free join reads none).
            await runJoinPass('tok', Date.now(), deps);
            expect(writeRaw).not.toHaveBeenCalled();
        });

        test('nothing stored, nothing written', async () => {
            const store = fileWith({});
            const deps = joiningAs(store, { getMemberChallenges: freeOpen(5) });
            await runJoinPass('tok', Date.now(), deps);
            expect(store.writeRaw).not.toHaveBeenCalled();
        });

        test.each([new Error('read-only'), new Error('')])(
            'a store that cannot be written is logged, and the pass goes on (%s)',
            async (failure) => {
                const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
                logged.withCategory().warning.mockClear();
                const stored = JSON.stringify(claims());
                const deps = joiningAs(
                    invalid<ReturnType<typeof fileWith>>({
                        readRaw: () => stored,
                        writeRaw: () => {
                            throw failure;
                        },
                    }),
                    { getMemberChallenges: freeOpen(5) },
                );
                expect((await runJoinPass('tok', Date.now(), deps)).results).toEqual([{ id: 5, status: 'joined' }]);
                expect(
                    logged
                        .withCategory()
                        .warning.mock.calls.some(([msg]) =>
                            String(msg).startsWith('could not prune the unlock markers:'),
                        ),
                ).toBe(true);
            },
        );
    });

    describe('the balance before a payment is kept in its claim for the user to compare, and nothing decides on it', () => {
        const noAnswer = double<'coinsUnlock'>(async () => ({ ok: false, raw: null, unclear: true }));
        const failingSubmit = double<'submitToChallenge'>(async () => ({ ok: false, raw: null }));

        test('a manual join records the balance its own affordability read gave: no read of its own, and it is shown back', async () => {
            const store = fileWith({});
            const deps = joiningAs(store, { coinsUnlock: noAnswer });
            const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
            expect(res).toMatchObject({ status: 'charged-pending-submit', reason: 'unconfirmed', coinsBefore: 500 });
            expect(deps.getBankroll).toHaveBeenCalledTimes(1);
            expect(store.read()).toEqual({
                '2': { unlockedAt: expect.any(Number), coinsBefore: 500, unconfirmed: true },
            });
        });

        test('the next attempt shows the recorded balance again, and reads none', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true, coinsBefore: 500 } });
            const deps = joiningAs(store, { submitToChallenge: failingSubmit, getBankroll: balance({ coins: 3 }) });
            const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
            expect(res).toMatchObject({ status: 'charged-pending-submit', reason: 'unconfirmed', coinsBefore: 500 });
            expect(deps.getBankroll).not.toHaveBeenCalled();
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
        });

        test('the automatic pass records the balance it already holds', async () => {
            const store = fileWith({});
            const deps = joiningAs(store, { coinsUnlock: noAnswer });
            await runJoinPass('tok', Date.now(), deps);
            expect(store.read()).toEqual({
                '2': { unlockedAt: expect.any(Number), coinsBefore: 500, unconfirmed: true },
            });
            expect(deps.getBankroll).toHaveBeenCalledTimes(1);
        });

        test('a payment that was answered keeps the number too, but is worded as charged: it is no unconfirmed payment', async () => {
            const store = fileWith({});
            const deps = joiningAs(store, { submitToChallenge: failingSubmit });
            const res = await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
            expect(res).toMatchObject({ status: 'charged-pending-submit', reason: undefined, coinsBefore: undefined });
            expect(store.read()['2']).toEqual({ unlockedAt: expect.any(Number), coinsBefore: 500 });
        });

        test('a balance that was not known is not invented, and a claim from before this has none', async () => {
            const store = fileWith({});
            const deps = joiningAs(store, { coinsUnlock: noAnswer });
            const direct = await performJoin(invalid({ id: 2, join_coins: 100 }), 'tok', deps, 100);
            expect(direct.coinsBefore).toBeUndefined();
            expect(store.read()['2']).toEqual({ unlockedAt: expect.any(Number), unconfirmed: true });
            const old = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true } });
            const res = await joinChallengeSingle(2, 'tok', joiningAs(old, { submitToChallenge: failingSubmit }), {
                spendCoins: true,
            });
            expect(res.coinsBefore).toBeUndefined();
        });
    });

    describe('a submit that continues on a claim holds the unlock lock, and the claim is cleared under it too', () => {
        const release = jest.fn();
        const stateRelease = jest.fn();
        // The answers are for the challenge locks, in turn; the lock of the claims file is always had.
        const lockOf = (answers: boolean[]) =>
            jest.fn<ReturnType<typeof AcquireUnlockLock>, Parameters<typeof AcquireUnlockLock>>((id) =>
                id === 'joinstate' ? { ok: true, release: stateRelease } : { ok: answers.shift() ?? true, release },
            );
        const challengeLocks = (acquire: ReturnType<typeof lockOf>) =>
            acquire.mock.calls.filter(([id]) => id !== 'joinstate');
        // Old enough to be pruned when its challenge is no longer open, and nowhere near 30 days.
        const OLD_AT = RECENT - 7 * 60 * 60 * 1000;
        const OLD_JOINED = { unlockedAt: OLD_AT, joinedAt: OLD_AT };

        beforeEach(() => {
            release.mockClear();
            stateRelease.mockClear();
        });

        test('a lock another process holds submits nothing: busy', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            const deps = joiningAs(store, { acquireUnlockLock: lockOf([false]) });
            expect(await joinChallengeSingle(2, 'tok', deps)).toMatchObject({ status: 'busy' });
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(store.read()).toEqual({ '2': { unlockedAt: RECENT } });
        });

        test('the claim is read again under the lock: gone by then (another process forgot it), nothing is submitted', async () => {
            const claim = JSON.stringify({ '2': { unlockedAt: RECENT } });
            let reads = 0;
            const store = invalid<ReturnType<typeof fileWith>>({
                // The caller's and the join's own read see it; the one under the lock does not.
                readRaw: () => (++reads <= 2 ? claim : '{}'),
                writeRaw: jest.fn(),
            });
            const deps = joiningAs(store, { acquireUnlockLock: lockOf([]) });
            expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toMatchObject({
                status: 'failed-no-charge',
            });
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(release).toHaveBeenCalledTimes(1);
        });

        describe('a claims-file lock the app cannot make at all', () => {
            const unavailableState = () =>
                jest.fn<ReturnType<typeof AcquireUnlockLock>, Parameters<typeof AcquireUnlockLock>>((id) =>
                    id === 'joinstate'
                        ? { ok: false, release: stateRelease, unavailable: true }
                        : { ok: true, release },
                );

            test('no coins are spent without a claim recorded, and the log says why, not "locked by another process"', async () => {
                const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
                const store = fileWith({});
                const deps = joiningAs(store, { acquireUnlockLock: unavailableState() });
                expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toMatchObject({
                    status: 'failed-no-charge',
                });
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                expect(logged.withCategory().error).toHaveBeenCalledWith(
                    expect.stringContaining('the app cannot create its lock files in its data folder'),
                    null,
                );
                // It does not wait for a lock that will not come: asked for once per change, not once per ten milliseconds.
                expect(deps.acquireUnlockLock).toHaveBeenCalledTimes(2);
            });

            test('forgetting a payment says the same, to the dialog and the CLI', async () => {
                const store = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true } });
                const deps = joiningAs(store, { acquireUnlockLock: unavailableState() });
                expect(await forgetUnconfirmedPayment(2, 'tok', deps)).toEqual({
                    status: 'locks-unavailable',
                    challengeId: 2,
                });
                expect(store.read()).toEqual({ '2': { unlockedAt: RECENT, unconfirmed: true } });
            });
        });

        test('the claims file’s lock is one of the app’s own, a challenge’s is not: they are asked for apart', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            const acquire = lockOf([]);
            const deps = joiningAs(store, { acquireUnlockLock: acquire });
            await joinChallengeSingle(2, 'tok', deps);
            const asked = acquire.mock.calls;
            const claimsFile = asked.filter(([id]) => id === 'joinstate');
            const challenge = asked.filter(([id]) => id !== 'joinstate');
            expect(claimsFile.length).toBeGreaterThan(0);
            expect(challenge.length).toBeGreaterThan(0);
            expect(claimsFile.every(([, options]) => options?.internal)).toBe(true);
            expect(challenge.every(([, options]) => !options?.internal)).toBe(true);
        });

        test('submitting and marking the claim joined happen under one lock, which is let go', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            const acquire = lockOf([]);
            const deps = joiningAs(store, { acquireUnlockLock: acquire });
            expect((await joinChallengeSingle(2, 'tok', deps)).status).toBe('joined');
            expect(challengeLocks(acquire)).toHaveLength(1);
            expect(release).toHaveBeenCalledTimes(1);
            expect(stateRelease).toHaveBeenCalled();
            expect(store.read()).toEqual({ '2': JOINED });
        });

        test('after a fresh unlock the claim is marked joined under the lock again; a lock held then leaves it as it is', async () => {
            const free = fileWith({});
            expect(
                (
                    await joinChallengeSingle(2, 'tok', joiningAs(free, { acquireUnlockLock: lockOf([]) }), {
                        spendCoins: true,
                    })
                ).status,
            ).toBe('joined');
            expect(free.read()).toEqual({ '2': JOINED });
            const held = fileWith({});
            // The unlock section gets its lock, the clearing after the submit does not.
            const deps = joiningAs(held, { acquireUnlockLock: lockOf([true, false]) });
            expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe('joined');
            expect(held.read()).toEqual({ '2': expect.not.objectContaining({ joinedAt: expect.anything() }) });
        });

        test('pruning leaves a challenge whose lock another process holds, and says nothing of what it did not drop', async () => {
            const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
            logged.withCategory().debug.mockClear();
            const store = fileWith({ '7': OLD_JOINED, '8': OLD_JOINED });
            const acquire = jest.fn((id: string | number) => ({ ok: String(id) !== '7', release }));
            const deps = joiningAs(store, {
                getMemberChallenges: openList([{ id: 5, join_coins: 0, type: 'flash' }]),
                acquireUnlockLock: acquire,
            });
            await runJoinPass('tok', Date.now(), deps);
            expect(Object.keys(store.read())).toContain('7');
            expect(Object.keys(store.read())).not.toContain('8');
            expect(logged.withCategory().debug).toHaveBeenCalledWith(
                'dropped 1 unlock claim(s) that are no longer needed',
                null,
            );
        });

        test('a prune whose write fails does not claim to have dropped anything', async () => {
            const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
            logged.withCategory().debug.mockClear();
            const stored = JSON.stringify({ '7': OLD_JOINED });
            const deps = joiningAs(
                invalid<ReturnType<typeof fileWith>>({
                    readRaw: () => stored,
                    writeRaw: () => {
                        throw new Error('read-only');
                    },
                }),
                { getMemberChallenges: openList([{ id: 5, join_coins: 0, type: 'flash' }]) },
            );
            await runJoinPass('tok', Date.now(), deps);
            expect(logged.withCategory().warning).toHaveBeenCalledWith(
                'could not prune the unlock markers: read-only',
                null,
            );
            expect(logged.withCategory().debug).not.toHaveBeenCalledWith(
                expect.stringContaining('dropped'),
                expect.anything(),
            );
        });
    });

    describe("the claims file is changed under its own lock: two processes never drop each other's change", () => {
        const unlock = jest.fn();
        let clock = 0;

        beforeEach(() => {
            clock = Date.now();
            jest.spyOn(Date, 'now').mockImplementation(() => clock);
            // Waiting moves the clock instead of the process: the bounded wait is then measured in steps.
            jest.spyOn(Atomics, 'wait').mockImplementation(() => {
                clock += 10;
                return 'timed-out';
            });
            unlock.mockClear();
        });

        afterEach(() => {
            jest.restoreAllMocks();
        });

        const lockedFor = (busyFor: number) => {
            let refusals = busyFor;
            return jest.fn((id: string | number) => ({
                ok: id !== 'joinstate' || refusals-- <= 0,
                release: unlock,
            }));
        };

        test('a lock held a moment is waited for, and the claim is then recorded', async () => {
            const store = fileWith({});
            const deps = joiningAs(store, { acquireUnlockLock: lockedFor(3) });
            expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe('joined');
            expect(Atomics.wait).toHaveBeenCalledTimes(3);
        });

        test('a lock that stays held for longer than the wait: the claim cannot be written, so no coins are spent', async () => {
            const store = fileWith({});
            const deps = joiningAs(store, { acquireUnlockLock: lockedFor(Number.POSITIVE_INFINITY) });
            expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toMatchObject({
                status: 'failed-no-charge',
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(store.writeRaw).not.toHaveBeenCalled();
            // About half a second of waiting, in small steps.
            const waited = jest.mocked(Atomics.wait).mock.calls.length;
            expect(waited).toBeGreaterThanOrEqual(40);
            expect(waited).toBeLessThanOrEqual(60);
        });

        test('what it could not change it says, and a claim it could not clear stays', async () => {
            const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            // The claims file is locked from the start: the submit goes on the claim, but its removal cannot.
            const deps = joiningAs(store, { acquireUnlockLock: lockedFor(Number.POSITIVE_INFINITY) });
            expect((await joinChallengeSingle(2, 'tok', deps)).status).toBe('joined');
            expect(Object.keys(store.read())).toEqual(['2']);
            expect(logged.withCategory().warning).toHaveBeenCalledWith(
                'could not mark the unlock marker for 2 as joined: join-state is locked by another process — nothing written',
                null,
            );
        });

        // Two processes, as far as one file can tell: a lock registry they share, and a store they both write.
        const sharedLocks = () => {
            const held = new Set<string>();
            return jest.fn((id: string | number) => {
                const key = String(id);
                if (held.has(key)) return { ok: false, release: () => {} };
                held.add(key);
                return { ok: true, release: () => held.delete(key) };
            });
        };

        test('two writers contend for the file: the one that waits does not write over the other, and both claims end up kept', async () => {
            const locks = sharedLocks();
            const state = fileWith({});
            const first = joiningAs(state, { acquireUnlockLock: locks });
            const second = joiningAs(state, { acquireUnlockLock: locks });
            let secondTried: Promise<boolean> | null = null;
            const read = state.readRaw;
            // The second process comes in while the first is between its read and its write.
            let once = true;
            state.readRaw = () => {
                const raw = read();
                if (once) {
                    once = false;
                    secondTried = recorded(second, 8, null);
                }
                return raw;
            };
            expect(await recorded(first, 7, null)).toBe(true);
            // The lock held the second out for its whole wait: it records nothing (and so spends nothing).
            expect(await secondTried).toBe(false);
            expect(Object.keys(state.read())).toEqual(['7']);
            // Its retry, once the file is free, keeps what the first wrote.
            expect(await recorded(second, 8, null)).toBe(true);
            expect(Object.keys(state.read()).sort()).toEqual(['7', '8']);
        });

        test('a claim another holder recorded since the join looked is never overwritten, and nothing is paid for it', async () => {
            const claim = JSON.stringify({ '2': { unlockedAt: RECENT, unconfirmed: true } });
            // The caller's, the join's own and the unlock section's reads see none; the write's read sees the other's.
            let reads = 0;
            const writeRaw = jest.fn();
            const store = invalid<ReturnType<typeof fileWith>>({
                readRaw: () => (++reads <= 3 ? '{}' : claim),
                writeRaw,
            });
            const deps = joiningAs(store);
            // The other is unlocking this challenge now, and its unlock may still be refused: nothing is said of a
            // payment, the claim is left as it is, and the next pass finds it and only submits.
            expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toMatchObject({
                status: 'busy',
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(writeRaw).not.toHaveBeenCalled();
        });

        test('a second record for the same challenge is refused, whoever holds the lock — a stored keyed one too', async () => {
            const stored = fileWith({ '2': { unlockedAt: RECENT } });
            expect(await recorded(joiningAs(stored), 2, null)).toBe(false);
            const keyed = fileWith({ [`${A}:2`]: { unlockedAt: RECENT } });
            expect(await recorded(joiningAs(keyed), 2, null)).toBe(false);
        });

        describe('a refused unlock whose claim cannot be removed does not leave it looking confirmed', () => {
            const refusal = { ok: false, raw: { success: false } };
            const attempt = (busyForWaits: number) => {
                const store = fileWith({});
                const waitsSoFar = () => jest.mocked(Atomics.wait).mock.calls.length;
                let armed = false;
                const deps = joiningAs(store, {
                    // The claims file is held by someone else from the moment the unlock is refused, for a while.
                    acquireUnlockLock: jest.fn((id: string | number) => ({
                        ok: id !== 'joinstate' || !armed || waitsSoFar() >= busyForWaits,
                        release: unlock,
                    })),
                    coinsUnlock: double<'coinsUnlock'>(async () => {
                        armed = true;
                        return refusal;
                    }),
                });
                return { store, deps };
            };

            // The first removal waits the whole half second (about 50 steps); the second, a tenth of it.
            test('a lock that frees up in time lets it go: the removal is tried once more, briefly', async () => {
                const { store, deps } = attempt(56);
                expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe(
                    'failed-no-charge',
                );
                expect(store.read()).toEqual({});
                expect(jest.mocked(Atomics.wait).mock.calls.length).toBeLessThanOrEqual(62);
            });

            test('a file that cannot be read is not waited for again: it will not be better a moment later', async () => {
                const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
                const store = fileWith({});
                const acquire = jest.fn((_id: string | number) => ({ ok: true, release: unlock }));
                let armed = false;
                const read = store.readRaw;
                store.readRaw = () => (armed ? '{not json' : read());
                const deps = joiningAs(store, {
                    acquireUnlockLock: acquire,
                    coinsUnlock: double<'coinsUnlock'>(async () => {
                        armed = true;
                        return refusal;
                    }),
                });
                expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe(
                    'failed-no-charge',
                );
                // The claim record, one removal, one flag: no second removal.
                expect(acquire.mock.calls.filter(([id]) => id === 'joinstate')).toHaveLength(3);
                expect(Atomics.wait).not.toHaveBeenCalled();
                expect(logged.withCategory().error).toHaveBeenCalledWith(
                    expect.stringContaining('it could not be flagged either'),
                    null,
                );
            });

            test('and when it never does, it is flagged unconfirmed instead, so it can be forgotten', async () => {
                const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
                const { store, deps } = attempt(90);
                expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe(
                    'failed-no-charge',
                );
                expect(store.read()).toEqual({ '2': expect.objectContaining({ unconfirmed: true }) });
                expect(logged.withCategory().error).toHaveBeenCalledWith(
                    expect.stringContaining('it is flagged as unconfirmed, so it can be forgotten'),
                    null,
                );
            });

            test('and when it cannot be flagged either, that is logged', async () => {
                const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
                const { store, deps } = attempt(Number.POSITIVE_INFINITY);
                expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe(
                    'failed-no-charge',
                );
                expect(Object.keys(store.read())).toEqual(['2']);
                expect(logged.withCategory().error).toHaveBeenCalledWith(
                    expect.stringContaining('it could not be flagged either'),
                    null,
                );
            });
        });

        test('a claims file that is locked when the user forgets is "busy", not "unreadable"', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true } });
            const deps = joiningAs(store, { acquireUnlockLock: lockedFor(Number.POSITIVE_INFINITY) });
            expect(await forgetUnconfirmedPayment(2, 'tok', deps)).toEqual({ status: 'busy', challengeId: 2 });
            expect(store.writeRaw).not.toHaveBeenCalled();
        });

        test('every lock it takes is let go, also when the change fails', async () => {
            const store = invalid<ReturnType<typeof fileWith>>({
                readRaw: () => '{}',
                writeRaw: () => {
                    throw new Error('read-only');
                },
            });
            const deps = joiningAs(store, { acquireUnlockLock: lockedFor(0) });
            await joinChallengeSingle(2, 'tok', deps, { spendCoins: true });
            expect(unlock).toHaveBeenCalled();
            expect(jest.mocked(deps.acquireUnlockLock!).mock.calls.length).toBe(unlock.mock.calls.length);
        });
    });

    describe('the user forgetting an unconfirmed payment', () => {
        const forgetting = (store: ReturnType<typeof fileWith>, over: Partial<JoinDeps> = {}) => joiningAs(store, over);

        test('an unconfirmed claim goes, and the next join asks for its price', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true } });
            const deps = forgetting(store);
            expect(await forgetUnconfirmedPayment(2, 'tok', deps)).toEqual({ status: 'forgotten', challengeId: 2 });
            expect(Object.keys(store.read())).toEqual([]);
            expect(await joinChallengeSingle(2, 'tok', deps)).toEqual({
                status: 'needs-confirm',
                challengeId: 2,
                cost: 100,
            });
        });

        test('never a claim known to have been charged', async () => {
            const own = fileWith({ '2': { unlockedAt: RECENT } });
            expect((await forgetUnconfirmedPayment(2, 'tok', forgetting(own))).status).toBe('nothing-to-forget');
            expect(own.writeRaw).not.toHaveBeenCalled();
            const empty = fileWith({});
            expect((await forgetUnconfirmedPayment(2, 'tok', forgetting(empty))).status).toBe('nothing-to-forget');
        });

        test('no token and an unreadable file change nothing', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true } });
            expect((await forgetUnconfirmedPayment(2, '', forgetting(store))).status).toBe('not-authenticated');
            const corrupt = { readRaw: () => 'not json{{', writeRaw: jest.fn<void, [string]>() };
            const deps = forgetting(invalid<ReturnType<typeof fileWith>>(corrupt));
            expect((await forgetUnconfirmedPayment(2, 'tok', deps)).status).toBe('unreadable');
            expect(corrupt.writeRaw).not.toHaveBeenCalled();
            expect(store.writeRaw).not.toHaveBeenCalled();
        });

        test('under the unlock lock: a held lock or a join under way is busy, and the lock is let go afterwards', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true } });
            const release = jest.fn();
            const held = forgetting(store, { acquireUnlockLock: () => ({ ok: false, release }) });
            expect((await forgetUnconfirmedPayment(2, 'tok', held)).status).toBe('busy');
            inFlight.add('2');
            expect((await forgetUnconfirmedPayment(2, 'tok', forgetting(store))).status).toBe('busy');
            inFlight.delete('2');
            const free = forgetting(store, { acquireUnlockLock: () => ({ ok: true, release }) });
            expect((await forgetUnconfirmedPayment(2, 'tok', free)).status).toBe('forgotten');
            // The challenge's lock, and the claims file's under it.
            expect(release).toHaveBeenCalledTimes(2);
        });

        test('with no store (mock mode) there is nothing to forget', async () => {
            const deps = forgetting(fileWith({}), { joinStateStore: null });
            expect((await forgetUnconfirmedPayment(2, 'tok', deps)).status).toBe('nothing-to-forget');
        });

        test('a claim whose record is no object still reads as a claim: confirmed, with no balance', () => {
            expect(findClaim({ '2': 'not an object' }, 2)).toEqual({
                key: '2',
                unconfirmed: false,
                joined: false,
                coinsBefore: null,
            });
        });

        test('what it logs about the challenge has no line break to forge a log line with', async () => {
            const logged: LoggerMock = invalid(require('../../src/ts/core/logger'));
            const deps = forgetting(
                invalid<ReturnType<typeof fileWith>>({
                    readRaw: () => JSON.stringify({ '7\nforged line': { unlockedAt: RECENT, unconfirmed: true } }),
                    writeRaw: () => {
                        throw new Error('read-only');
                    },
                }),
            );
            await forgetUnconfirmedPayment('7\nforged line', 'tok', deps);
            const lines = logged.withCategory().warning.mock.calls.map(([msg]) => String(msg));
            expect(lines.some((line) => line.includes('7 forged line'))).toBe(true);
            expect(lines.some((line) => line.includes('\n'))).toBe(false);
        });
    });

    describe('a free join leaves every claim as it is', () => {
        const free = (store: ReturnType<typeof fileWith>) =>
            makeDeps({
                getMemberChallenges: openList([{ id: 2, join_coins: 0, type: 'flash' }]),
                joinStateStore: store,
            });

        test('whatever key it is stored under', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT }, [`${A}:9`]: { unlockedAt: RECENT } });
            expect((await joinChallengeSingle(2, 'tok', free(store), { spendCoins: false })).status).toBe('joined');
            expect(store.read()).toEqual({ '2': { unlockedAt: RECENT }, [`${A}:9`]: { unlockedAt: RECENT } });
            expect(store.writeRaw).not.toHaveBeenCalled();
        });
    });

    describe('a claim stays after its join, marked joined: the proof for a process that read the open list before', () => {
        const joined = { '2': { unlockedAt: RECENT, joinedAt: RECENT } };
        const nothingDone = (deps: ReturnType<typeof joiningAs>) => {
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        };

        test.each([
            [
                'a manual join',
                (deps: ReturnType<typeof joiningAs>) => joinChallengeSingle(2, 'tok', deps, { spendCoins: true }),
            ],
            [
                'a manual join without consent',
                (deps: ReturnType<typeof joiningAs>) => joinChallengeSingle(2, 'tok', deps),
            ],
        ])('%s of a challenge whose claim says joined unlocks nothing and submits nothing', async (_name, join) => {
            const store = fileWith(joined);
            const deps = joiningAs(store);
            expect(await join(deps)).toMatchObject({ status: 'failed-no-charge', reason: 'already-joined' });
            nothingDone(deps);
            // Refused before a photo is even chosen.
            expect(photoPicker.finalizePick).not.toHaveBeenCalled();
            expect(store.writeRaw).not.toHaveBeenCalled();
        });

        test('so does the automatic pass, and its answer is not the "charged, retry the submit" one', async () => {
            const store = fileWith(joined);
            const deps = joiningAs(store);
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 2, status: 'failed-no-charge' }]);
            nothingDone(deps);
        });

        test('two processes: one joins while the other, whose list was read before, is still choosing a photo', async () => {
            const store = fileWith({});
            // The first process joins: it unlocks, submits, and leaves its claim marked joined.
            const first = joiningAs(store);
            expect((await joinChallengeSingle(2, 'tok', first, { spendCoins: true })).status).toBe('joined');
            expect(store.read()).toEqual({ '2': JOINED });
            // The second looked before that: its early reads see no claim; the one under the lock sees the first's.
            let early = 2;
            const acquire = jest.fn((_id: string | number) => ({ ok: true, release: jest.fn() }));
            const second = joiningAs(
                invalid<ReturnType<typeof fileWith>>({
                    readRaw: () => (early-- > 0 ? '{}' : JSON.stringify(store.read())),
                    writeRaw: store.writeRaw,
                }),
                { acquireUnlockLock: acquire },
            );
            expect(await joinChallengeSingle(2, 'tok', second, { spendCoins: true })).toMatchObject({
                status: 'failed-no-charge',
            });
            nothingDone(second);
            // Refused in the unlock section itself: no second lock is taken to submit on the claim.
            expect(acquire.mock.calls.filter(([id]) => id !== 'joinstate')).toHaveLength(1);
            expect(first.coinsUnlock).toHaveBeenCalledTimes(1);
            expect(store.read()).toEqual({ '2': JOINED });
        });

        test('a claim that has joined by the time the submit takes the lock is not submitted on either', async () => {
            const unjoined = JSON.stringify({ '2': { unlockedAt: RECENT } });
            let reads = 0;
            const store = invalid<ReturnType<typeof fileWith>>({
                // The caller's and the join's own read see an ordinary claim; the one under the lock, a joined one.
                readRaw: () => (++reads <= 2 ? unjoined : JSON.stringify(joined)),
                writeRaw: jest.fn(),
            });
            const deps = joiningAs(store, { acquireUnlockLock: jest.fn(() => ({ ok: true, release: jest.fn() })) });
            expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toMatchObject({
                status: 'failed-no-charge',
            });
            nothingDone(deps);
        });

        test('the join of an unconfirmed claim keeps it, marked joined and no longer in doubt', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT, unconfirmed: true, coinsBefore: 500 } });
            expect((await joinChallengeSingle(2, 'tok', joiningAs(store))).status).toBe('joined');
            const kept = store.read()['2'];
            expect(kept).toEqual({ unlockedAt: RECENT, joinedAt: expect.any(Number) });
            expect(findClaim(store.read(), 2)).toMatchObject({ unconfirmed: false, joined: true });
        });

        test('it is never forgettable', async () => {
            const store = fileWith(joined);
            expect(await forgetUnconfirmedPayment(2, 'tok', joiningAs(store))).toEqual({
                status: 'nothing-to-forget',
                challengeId: 2,
            });
            expect(store.read()).toEqual(joined);
        });

        test('a claim whose record is no object is not marked: there is nothing to mark', () => {
            const store = fileWith({ '2': 'not an object' });
            markJoined(joiningAs(store), '2');
            expect(store.writeRaw).not.toHaveBeenCalled();
        });
    });
});

/**
 * Join timing from a rule matched on the candidate's class (photo count here):
 * the rule's window overrides the global one, and the percent-elapsed anchor
 * replaces the hours window rather than intersecting with it.
 */
describe('runJoinPass \u2014 join timing from class rules', () => {
    const HOUR = 3600;
    const NOW_MS = 1_700_000_000_000;
    const NOW_SEC = NOW_MS / 1000;
    // A 24h challenge that opened 20h ago: 83% elapsed, 4h left.
    const candidate = (over = {}) => ({
        id: 1,
        join_coins: 0,
        type: 'default',
        title: 'Seaside',
        max_photo_submits: 4,
        start_time: NOW_SEC - 20 * HOUR,
        close_time: NOW_SEC + 4 * HOUR,
        ...over,
    });
    const globalSetting = (map: Record<string, unknown>) =>
        settings.getEffectiveSetting.mockImplementation((k) =>
            Object.prototype.hasOwnProperty.call(map, k) ? map[k] : DEFAULT_SETTINGS[k],
        );

    test.each([
        ['after start', { autoJoinAfterHoursFromStart: 30 }],
        ['percent', { autoJoinAfterPercentElapsed: 95 }],
        ['before end', { autoJoinWithinHoursOfEnd: 1 }],
    ])('short challenges bypass %s timing, including rule timing', async (_name, timing) => {
        globalSetting({ autoJoinShortChallengesImmediately: true, ...timing });
        rulesGiveGroup(() => timing);
        const deps = makeDeps({ getMemberChallenges: openList([candidate({ start_time: NOW_SEC - 10 * HOUR })]) });
        await runJoinPass('tok', NOW_MS, deps);
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['after start', { autoJoinAfterHoursFromStart: 30 }],
        ['percent', { autoJoinAfterPercentElapsed: 95 }],
        ['before end', { autoJoinWithinHoursOfEnd: 1 }],
    ])('short challenges bypass global %s timing', async (_name, timing) => {
        globalSetting({ autoJoinShortChallengesImmediately: true, ...timing });
        const deps = makeDeps({ getMemberChallenges: openList([candidate({ start_time: NOW_SEC - 10 * HOUR })]) });
        await runJoinPass('tok', NOW_MS, deps);
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['disabled', false, NOW_SEC - 10 * HOUR, NOW_SEC + 4 * HOUR, false],
        ['86399 seconds', true, NOW_SEC - 10 * HOUR, NOW_SEC - 10 * HOUR + 86399, true],
        ['86400 seconds', true, NOW_SEC - 20 * HOUR, NOW_SEC + 4 * HOUR, false],
        ['long near end', true, NOW_SEC - 30 * HOUR, NOW_SEC + 4 * HOUR, false],
        ['missing start', true, undefined, NOW_SEC + 4 * HOUR, false],
        ['missing close', true, NOW_SEC - HOUR, undefined, false],
        ['zero start', true, 0, NOW_SEC + HOUR, false],
        ['negative start', true, -1, NOW_SEC + HOUR, false],
        ['zero close', true, NOW_SEC - HOUR, 0, false],
        ['negative close', true, NOW_SEC - HOUR, -1, false],
        ['infinite start', true, Infinity, NOW_SEC + HOUR, false],
        ['infinite close', true, NOW_SEC - HOUR, Infinity, false],
        ['reversed', true, NOW_SEC + 2 * HOUR, NOW_SEC + HOUR, false],
        ['zero runtime', true, NOW_SEC + HOUR, NOW_SEC + HOUR, false],
    ])('%s retains the correct timing decision', async (_name, enabled, start_time, close_time, joins) => {
        globalSetting({ autoJoinShortChallengesImmediately: enabled, autoJoinAfterHoursFromStart: 100 });
        const deps = makeDeps({ getMemberChallenges: openList([candidate({ start_time, close_time })]) });
        await runJoinPass('tok', NOW_MS, deps);
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(joins ? 1 : 0);
    });

    test('an incomplete mission does not prevent a short challenge joining', async () => {
        globalSetting({
            autoJoinShortChallengesImmediately: true,
            autoJoinWithinHoursOfEnd: 1,
            missionJoinEarly: true,
        });
        const deps = makeDeps({ getMemberChallenges: openList([candidate({ start_time: NOW_SEC - 10 * HOUR })]) });
        const missions = { join: 2, fill: 0, turbo: 0, boost: 0, vote: 0 };
        await runJoinPass('tok', NOW_MS, deps, missions);
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
        expect(missions.join).toBe(1);
    });

    test('does not report an after-start clamp when short timing is bypassed', async () => {
        globalSetting({ autoJoinShortChallengesImmediately: true, autoJoinAfterHoursFromStart: 100 });
        const deps = makeDeps({ getMemberChallenges: openList([candidate({ start_time: NOW_SEC - 10 * HOUR })]) });
        await runJoinPass('tok', NOW_MS, deps);
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
        const logger: LoggerMock = invalid(require('../../src/ts/core/logger'));
        expect(
            logger.withCategory().info.mock.calls.some(([message]) => message.includes('99% of the challenge')),
        ).toBe(false);
    });

    test.each([
        ['disabled auto join', { autoJoin: false }, {}],
        ['manual only', { manualPhotosOnly: true }, {}],
        ['excluded type', { autoJoinExcludeTypes: 'default' }, {}],
        ['full', {}, { players: 100, max_players: 100 }],
        ['closed', {}, { close_time: NOW_SEC - 1 }],
        ['coin cap', { autoJoinMaxCoins: 0 }, { join_coins: 100 }],
        ['coin budget', { autoJoinCycleCoinBudget: 0 }, { join_coins: 100 }],
    ])('%s still prevents a short challenge joining', async (_name, setting, fields) => {
        globalSetting({ autoJoinShortChallengesImmediately: true, autoJoinAfterHoursFromStart: 100, ...setting });
        const deps = makeDeps({
            getMemberChallenges: openList([candidate({ start_time: NOW_SEC - 10 * HOUR, ...fields })]),
        });
        await runJoinPass('tok', NOW_MS, deps);
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('a photo-count rule overrides the global window for its class', async () => {
        // Global says "only in the last hour" \u2014 this candidate has 4h left.
        globalSetting({ autoJoinWithinHoursOfEnd: 1 });
        // The rule widens it to 6h, so this one joins.
        rulesGiveGroup((target) => (target?.max_photo_submits === 4 ? { autoJoinWithinHoursOfEnd: 6 } : null));
        const deps = makeDeps({ getMemberChallenges: openList([candidate()]) });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(1);
        expect(deps.submitToChallenge).toHaveBeenCalled();
    });

    test('a class rule can also make the timing STRICTER than the global', async () => {
        globalSetting({ autoJoinWithinHoursOfEnd: 48 });
        rulesGiveGroup((target) => (target?.max_photo_submits === 4 ? { autoJoinWithinHoursOfEnd: 1 } : null));
        const deps = makeDeps({ getMemberChallenges: openList([candidate()]) });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(0);
        expect(res.results[0].status).toBe('skipped:too-early');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('a percent rule REPLACES an inherited hours window, it does not intersect it', async () => {
        // The global hours window alone would defer (1h allowed, 4h left).
        globalSetting({ autoJoinWithinHoursOfEnd: 1 });
        // 83% elapsed clears a 75% anchor, so the candidate joins.
        rulesGiveGroup((target) => (target?.max_photo_submits === 4 ? { autoJoinAfterPercentElapsed: 75 } : null));
        const deps = makeDeps({ getMemberChallenges: openList([candidate()]) });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(1);
    });

    test('a percent rule defers a candidate that has not run long enough yet', async () => {
        globalSetting({ autoJoinWithinHoursOfEnd: 0 });
        rulesGiveGroup((target) => (target?.max_photo_submits === 4 ? { autoJoinAfterPercentElapsed: 90 } : null));
        const deps = makeDeps({ getMemberChallenges: openList([candidate()]) });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(0);
        expect(res.results[0].status).toBe('skipped:too-early');
    });

    test('the same percent anchor defers a long challenge and joins a short one', async () => {
        globalSetting({ autoJoinWithinHoursOfEnd: 0, autoJoinAfterPercentElapsed: 75 });
        const deps = makeDeps({
            getMemberChallenges: openList([
                // 24h challenge, 20h in (83%) \u2014 joins.
                candidate({ id: 1 }),
                // 515.7h exhibition, 20h in (4%) \u2014 deferred, though it has the
                // same 4h-vs-hours shape a fixed window could not tell apart.
                candidate({
                    id: 2,
                    type: 'exhibition',
                    title: 'My Best Shot',
                    close_time: NOW_SEC + 495.7 * HOUR,
                }),
            ]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(1);
        expect(res.results.map((r) => r.status)).toEqual(['joined', 'skipped:too-early']);
    });

    test('a candidate with no start_time is deferred, never joined early', async () => {
        globalSetting({ autoJoinWithinHoursOfEnd: 0, autoJoinAfterPercentElapsed: 75 });
        const deps = makeDeps({
            getMemberChallenges: openList([candidate({ start_time: undefined })]),
        });
        const res = await runJoinPass('tok', NOW_MS, deps);
        expect(res.joined).toBe(0);
        expect(res.results[0].status).toBe('skipped:start-time-unknown');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });
});

describe('joinChallenges — edge paths', () => {
    const logger: LoggerMock = invalid(require('../../src/ts/core/logger'));
    const autoFill = jest.mocked(require('../../src/ts/core/services/autoFill') as typeof autoFillModule);
    const warnings = () => logger.withCategory().warning.mock.calls.map(([msg]) => msg);
    const errors = () => logger.withCategory().error.mock.calls.map(([msg]) => msg);

    describe('title matching', () => {
        test('a titleless candidate still consults the rules (they may key on tags, type, photos, runtime)', () => {
            rulesGive(() => ({ autoJoinMaxCoins: 7 }));
            expect(resolveJoinSetting('autoJoinMaxCoins', invalid({ tags: ['Exhibition'] }))).toBe(7);
            expect(settings.resolveRuleSetting).toHaveBeenCalledWith('autoJoinMaxCoins', { tags: ['Exhibition'] });
        });

        test('a rule opt-in on a titleless candidate bypasses an excluded type', async () => {
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinExcludeTypes' ? 'flash' : DEFAULT_SETTINGS[k],
            );
            settings.hasRuleJoinOptIn.mockImplementation(
                (target) => Array.isArray(target?.tags) && target.tags.includes('Exhibition'),
            );
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { id: 1, join_coins: 0, type: 'flash', tags: ['Exhibition'] },
                    { id: 2, join_coins: 0, type: 'flash', tags: [] },
                ]),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([
                { id: 1, status: 'joined' },
                { id: 2, status: 'skipped:excluded-type' },
            ]);
        });
    });

    describe('arming (anyTitleRuleEnablesAutoJoin)', () => {
        beforeEach(() => {
            settings.getEffectiveSetting.mockImplementation((k) => (k === 'autoJoin' ? false : DEFAULT_SETTINGS[k]));
        });

        test('a non-array rules value never arms', () => {
            settings.getTitleRules.mockReturnValue(invalid({ not: 'a list' }));
            expect(isAutoJoinActive()).toBe(false);
        });

        test('a rule without a profile name is skipped; a later profiled rule arms', () => {
            settings.getTitleRules.mockReturnValue([
                { title: 'A', profile: '' },
                { title: 'B', profile: 'p' },
            ]);
            settings.getChallengeProfiles.mockReturnValue({ p: { autoJoin: true } });
            expect(isAutoJoinActive()).toBe(true);
        });
    });

    describe('join-window diagnostics', () => {
        test('a null candidate is deferred and the diagnostic reports no fields', async () => {
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinWithinHoursOfEnd' ? 24 : DEFAULT_SETTINGS[k],
            );
            const deps = makeDeps({ getMemberChallenges: openList([null]) });
            const res = await runJoinPass('tok', 1_700_000_000_000, deps);
            expect(res.results).toEqual([{ id: undefined, status: 'skipped:close-time-unknown' }]);
            expect(warnings().some((m) => m.includes('no readable close_time') && m.endsWith('(none)'))).toBe(true);
        });
    });

    describe('join-state store failures', () => {
        test('a store whose read throws is unreadable → no spend (Error and non-Error)', async () => {
            for (const thrown of [new Error('EIO'), 'raw-failure']) {
                jest.clearAllMocks();
                const deps = makeDeps({
                    joinStateStore: {
                        readRaw: () => {
                            throw thrown;
                        },
                        writeRaw: jest.fn(),
                    },
                });
                const res = await performJoin(invalid({ id: 3 }), 'tok', deps, 100);
                expect(res).toEqual({ status: 'failed-no-charge', charged: 0 });
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                const text = thrown instanceof Error ? thrown.message : thrown;
                expect(warnings()).toContain(`could not read join-state: ${text}`);
            }
        });

        test.each([[''], ['  \n']])(
            'a join-state file that is empty (%j) is unreadable, not "no claims": a write cut short may have held one',
            async (empty) => {
                const store = { readRaw: () => empty, writeRaw: jest.fn() };
                const deps = makeDeps({ joinStateStore: store });
                expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({
                    status: 'failed-no-charge',
                    charged: 0,
                });
                expect(deps.coinsUnlock).not.toHaveBeenCalled();
                expect(store.writeRaw).not.toHaveBeenCalled();
                expect(warnings()).toContain('join-state file is empty — treating as unreadable');
            },
        );

        test('a join-state file that is valid JSON but not an object is unreadable → no spend', async () => {
            const deps = makeDeps({ joinStateStore: { readRaw: () => '[1,2]', writeRaw: jest.fn() } });
            expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({
                status: 'failed-no-charge',
                charged: 0,
            });
            expect(warnings()).toContain('join-state file is malformed (not an object) — treating as unreadable');
            expect(errors()).toContain('challenge 3: join-state is unreadable — not spending coins');
        });

        // A store that reads as the given files in turn, then as a corrupt one: a writer that read it as empty would wipe
        // every other claim on its next write.
        const readsThenCorrupt = (files: string[]) => {
            const queue = [...files];
            const writeRaw = jest.fn<void, [string]>();
            return { readRaw: () => (queue.length > 0 ? queue.shift()! : 'not json{{'), writeRaw };
        };

        test('a claim cannot be recorded when the file became unreadable since it was checked: no spend, nothing written', async () => {
            // The join's own read, the unlock section's read, then the writer's.
            const store = readsThenCorrupt(['{}', '{}']);
            const deps = makeDeps({ joinStateStore: store });
            expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({
                status: 'failed-no-charge',
                charged: 0,
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(store.writeRaw).not.toHaveBeenCalled();
        });

        test('an unlock that got no answer cannot be flagged in an unreadable file: nothing written, worded as charged', async () => {
            const store = readsThenCorrupt(['{}', '{}', '{}']);
            const deps = makeDeps({
                joinStateStore: store,
                coinsUnlock: double<'coinsUnlock'>(async () => ({ ok: false, raw: null, unclear: true })),
            });
            const outcome = await performJoin(invalid({ id: 3 }), 'tok', deps, 100);
            expect(outcome).toMatchObject({ status: 'charged-pending-submit', maybeCharged: 100 });
            expect(outcome.reason).toBeUndefined();
            // Only the claim itself was written; the flag was not, so the other claims were not wiped.
            expect(store.writeRaw).toHaveBeenCalledTimes(1);
        });

        test('a claim is not cleared from an unreadable file after a successful join: nothing written, the join still succeeds', async () => {
            // The join's own read and the one under the lock before the submit, then a corrupt file.
            const claims = JSON.stringify({ 4: { unlockedAt: RECENT }, 5: { unlockedAt: RECENT } });
            const store = readsThenCorrupt([claims, claims]);
            const deps = makeDeps({ joinStateStore: store });
            expect(await performJoin(invalid({ id: 4 }), 'tok', deps, 100)).toMatchObject({ status: 'joined' });
            expect(store.writeRaw).not.toHaveBeenCalled();
            expect(warnings()).toContain(
                'could not mark the unlock marker for 4 as joined: join-state is unreadable — nothing written',
            );
        });

        test('a failure to clear the marker after a successful join is logged, the join still succeeds', async () => {
            let raw: string | null = JSON.stringify({ 4: { unlockedAt: RECENT } });
            const deps = makeDeps({
                joinStateStore: {
                    readRaw: () => raw,
                    writeRaw: jest.fn(() => {
                        throw new Error('read-only');
                    }),
                },
            });
            const res = await performJoin(invalid({ id: 4 }), 'tok', deps, 100);
            expect(res).toMatchObject({ status: 'joined', charged: 0 });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(warnings()).toContain('could not mark the unlock marker for 4 as joined: read-only');
            raw = null;
        });

        test('a non-Error thrown while persisting the claim refuses the spend and is reported as-is', async () => {
            const deps = makeDeps({
                joinStateStore: {
                    readRaw: () => null,
                    writeRaw: () => {
                        throw 'disk full';
                    },
                },
            });
            expect(await performJoin(invalid({ id: 4 }), 'tok', deps, 100)).toEqual({
                status: 'failed-no-charge',
                charged: 0,
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(warnings()).toContain('could not persist unlock marker for 4: disk full');
        });

        test('a non-Error thrown while clearing the marker is reported as-is', async () => {
            const deps = makeDeps({
                joinStateStore: {
                    readRaw: () => JSON.stringify({ 4: { unlockedAt: RECENT } }),
                    writeRaw: () => {
                        throw 'nope';
                    },
                },
            });
            await performJoin(invalid({ id: 4 }), 'tok', deps, 100);
            expect(warnings()).toContain('could not mark the unlock marker for 4 as joined: nope');
        });

        test('clearing a claim that is not there writes nothing, and counts as cleared', async () => {
            const writeRaw = jest.fn();
            const deps = makeDeps({ joinStateStore: { readRaw: () => JSON.stringify({ other: {} }), writeRaw } });
            expect(await clearUnlocked(deps, '5')).toBe('done');
            expect(writeRaw).not.toHaveBeenCalled();
        });
    });

    describe('mock mode (no join-state store)', () => {
        test('a paid join with joinStateStore null unlocks and submits without persisting', async () => {
            const deps = makeDeps({ joinStateStore: null });
            expect(await performJoin(invalid({ id: 6 }), 'tok', deps, 50)).toEqual({
                status: 'joined',
                charged: 50,
                imageId: 'imgA',
            });
            expect(deps.coinsUnlock).toHaveBeenCalledWith(6, 'tok');
        });
    });

    describe('performJoin — remaining outcomes', () => {
        test('another process unlocked between the first check and the lock → submit only, no re-charge', async () => {
            const reads = [
                null,
                JSON.stringify({ 8: { unlockedAt: RECENT } }),
                JSON.stringify({ 8: { unlockedAt: RECENT } }),
            ];
            const deps = makeDeps({ joinStateStore: { readRaw: () => reads.shift() ?? null, writeRaw: jest.fn() } });
            const res = await performJoin(invalid({ id: 8 }), 'tok', deps, 100);
            expect(res).toMatchObject({ status: 'joined', charged: 0 });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).toHaveBeenCalledWith(8, ['imgA'], 'tok');
        });

        test('a free join with a leftover marker cancelled before submit is not reported as charged', async () => {
            cancellation.isCancelled.mockReturnValue(true);
            const marked = JSON.stringify({ '2': { unlockedAt: RECENT } });
            const deps = makeDeps({ joinStateStore: { readRaw: () => marked, writeRaw: jest.fn() } });
            expect(await performJoin(invalid({ id: 2 }), 'tok', deps, 0)).toEqual({
                status: 'failed-no-charge',
                charged: 0,
            });
        });

        test('free join cancelled before submit → failed-no-charge', async () => {
            cancellation.isCancelled.mockReturnValue(true);
            const deps = makeDeps();
            expect(await performJoin(invalid({ id: 9 }), 'tok', deps, 0)).toEqual({
                status: 'failed-no-charge',
                charged: 0,
            });
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });

        test('free join whose submit fails → failed-no-charge', async () => {
            const deps = makeDeps({ submitToChallenge: double<'submitToChallenge'>(async () => ({ ok: false })) });
            expect(await performJoin(invalid({ id: 9 }), 'tok', deps, 0)).toEqual({
                status: 'failed-no-charge',
                charged: 0,
            });
        });

        test('a retried submit of an already-paid join that fails again stays pending, not re-charged', async () => {
            const deps = makeDeps({
                joinStateStore: { readRaw: () => JSON.stringify({ 10: { unlockedAt: RECENT } }), writeRaw: jest.fn() },
                submitToChallenge: double<'submitToChallenge'>(async () => null),
            });
            expect(await performJoin(invalid({ id: 10 }), 'tok', deps, 100)).toEqual({
                status: 'charged-pending-submit',
                charged: 0,
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
        });

        test('the photo library throwing skips the candidate (Error and non-Error)', async () => {
            for (const thrown of [new Error('library down'), 'raw']) {
                jest.clearAllMocks();
                autoFill.fetchCandidatesForChallenge.mockRejectedValueOnce(thrown);
                const deps = makeDeps();
                expect(await performJoin(invalid({ id: 11 }), 'tok', deps, 100)).toEqual({
                    status: 'skipped-no-photo',
                    charged: 0,
                });
                const text = thrown instanceof Error ? thrown.message : thrown;
                expect(warnings()).toContain(`could not read eligible photos for 11: ${text}`);
            }
        });

        test('an empty picker result is "no photo"', async () => {
            photoPicker.finalizePick.mockReturnValueOnce([]);
            const deps = makeDeps();
            expect((await performJoin(invalid({ id: 12 }), 'tok', deps, 100)).status).toBe('skipped-no-photo');
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
        });
    });

    describe('runJoinPass — remaining outcomes', () => {
        test('no token → not run', async () => {
            const deps = makeDeps();
            expect(await runJoinPass('', Date.now(), deps)).toEqual({ ran: false, joined: 0, results: [] });
            expect(deps.getMemberChallenges).not.toHaveBeenCalled();
        });

        test('listing open challenges throws → not run (Error and non-Error)', async () => {
            for (const thrown of [new Error('503'), 'raw']) {
                jest.clearAllMocks();
                const deps = makeDeps({ getMemberChallenges: jest.fn().mockRejectedValue(thrown) });
                expect(await runJoinPass('tok', Date.now(), deps)).toEqual({ ran: false, joined: 0, results: [] });
                const text = thrown instanceof Error ? thrown.message : thrown;
                expect(warnings()).toContain(`could not list open challenges: ${text}`);
            }
        });

        test('a failed listing (null) is not "no open challenges": not run, and said so', async () => {
            const deps = makeDeps({ getMemberChallenges: double<'getMemberChallenges'>(async () => null) });
            expect(await runJoinPass('tok', Date.now(), deps)).toEqual({ ran: false, joined: 0, results: [] });
            expect(warnings()).toContain('could not list open challenges: the request failed');
            expect(deps.getBankroll).not.toHaveBeenCalled();
        });

        test('the pass only ever asks for open challenges, upcoming ones are never joined', async () => {
            const deps = makeDeps({
                getMemberChallenges: double<'getMemberChallenges'>(async (_token, filter) =>
                    filter === 'open' ? [] : [{ id: 9, join_coins: 0, type: 'flash', status: 'upcoming' }],
                ),
            });
            expect(await runJoinPass('tok', Date.now(), deps)).toEqual({ ran: true, joined: 0, results: [] });
            expect(deps.getMemberChallenges).toHaveBeenCalledTimes(1);
            expect(deps.getMemberChallenges).toHaveBeenCalledWith('tok', 'open');
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });

        test('no open challenges → ran, nothing joined, no balance read', async () => {
            const deps = makeDeps({ getMemberChallenges: openList([]) });
            expect(await runJoinPass('tok', Date.now(), deps)).toEqual({ ran: true, joined: 0, results: [] });
            expect(deps.getBankroll).not.toHaveBeenCalled();
        });

        test('a non-Error thrown by the balance read is reported and paid joins are skipped', async () => {
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 1, join_coins: 100, type: 'flash' }]),
                getBankroll: jest.fn().mockRejectedValue('bank down'),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.joined).toBe(0);
            expect(warnings()).toContain('could not read balance (paid joins skipped this pass): bank down');
        });

        test('a missing/invalid clock falls back to the wall clock for the join window', async () => {
            settings.getEffectiveSetting.mockImplementation((k) =>
                k === 'autoJoinWithinHoursOfEnd' ? 1 : DEFAULT_SETTINGS[k],
            );
            const closeSoon = Math.floor(Date.now() / 1000) + 600;
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 1, join_coins: 0, type: 'flash', close_time: closeSoon }]),
            });
            expect((await runJoinPass('tok', invalid(undefined), deps)).joined).toBe(1);
        });

        test('cancellation stops the pass before the next candidate', async () => {
            cancellation.isCancelled.mockReturnValue(true);
            const deps = makeDeps({ getMemberChallenges: openList([{ id: 1, join_coins: 0 }]) });
            expect(await runJoinPass('tok', Date.now(), deps)).toEqual({ ran: true, joined: 0, results: [] });
            expect(warnings()).toContain('join pass cancelled by user');
        });

        test('a numeric-string balance allows the paid join and is decremented for later candidates', async () => {
            // Budget (300) covers both joins, so only the balance can stop the second.
            const bankroll = { coins: '150' };
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { id: 1, join_coins: 100, type: 'flash' },
                    { id: 2, join_coins: 100, type: 'flash' },
                ]),
                getBankroll: double<'getBankroll'>(async () => bankroll),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results[0]).toEqual({ id: 1, status: 'joined' });
            expect(res.results[1]).toEqual({ id: 2, status: 'skipped:insufficient-coins' });
            expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
            expect(bankroll.coins).toBe(50);
        });

        test('a candidate with no eligible photo is reported and not counted as joined', async () => {
            photoPicker.finalizePick.mockReturnValue([]);
            const deps = makeDeps({ getMemberChallenges: openList([{ id: 1, join_coins: 0 }]) });
            expect(await runJoinPass('tok', Date.now(), deps)).toEqual({
                ran: true,
                joined: 0,
                results: [{ id: 1, status: 'skipped-no-photo' }],
            });
        });

        test('a thrown non-Error from a candidate join is logged by value', async () => {
            photoPicker.finalizePick.mockImplementationOnce(() => {
                throw 'picker boom';
            });
            const deps = makeDeps({ getMemberChallenges: openList([{ id: 1, join_coins: 0 }]) });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 1, status: 'error' }]);
            expect(warnings()).toContain('join failed for challenge 1: picker boom');
        });
    });

    describe('joinChallengeSingle — remaining outcomes', () => {
        const paid = () => openList([{ id: 2, join_coins: 100, type: 'flash' }]);

        test('no token → not-authenticated without any API call', async () => {
            const deps = makeDeps();
            expect(await joinChallengeSingle(2, invalid(null), deps)).toEqual({
                status: 'not-authenticated',
                challengeId: 2,
                cost: 0,
            });
            expect(deps.getMemberChallenges).not.toHaveBeenCalled();
        });

        test('omitting opts means "do not spend" → needs-confirm', async () => {
            const deps = makeDeps({ getMemberChallenges: paid() });
            expect(await joinChallengeSingle(2, 'tok', deps)).toEqual({
                status: 'needs-confirm',
                challengeId: 2,
                cost: 100,
            });
        });

        test('listing throws → fetch-failed (Error and non-Error)', async () => {
            for (const thrown of [new Error('503'), 'raw']) {
                const deps = makeDeps({ getMemberChallenges: jest.fn().mockRejectedValue(thrown) });
                expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toEqual({
                    status: 'fetch-failed',
                    challengeId: 2,
                    cost: 0,
                });
            }
        });

        test('a failed listing (null) → fetch-failed, and the upcoming list is not asked about', async () => {
            const deps = makeDeps({ getMemberChallenges: double<'getMemberChallenges'>(async () => null) });
            expect((await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).status).toBe('fetch-failed');
            expect(deps.getMemberChallenges).toHaveBeenCalledTimes(1);
        });

        describe('an id the live open list does not hold', () => {
            // Open and upcoming answer apart, as the server does.
            const lists = (upcoming: unknown) =>
                double<'getMemberChallenges'>(async (_token, filter) => (filter === 'upcoming' ? upcoming : []));
            const spent = (deps: ReturnType<typeof makeDeps>) =>
                [deps.coinsUnlock, deps.submitToChallenge].some((fn) => jest.mocked(fn).mock.calls.length > 0);

            test.each([[true], [false]])(
                'named by a live upcoming call → not-started, nothing spent (spendCoins %p)',
                async (spendCoins) => {
                    const deps = makeDeps({ getMemberChallenges: lists([{ id: 7, join_coins: 100 }]) });
                    expect(await joinChallengeSingle(7, 'tok', deps, { spendCoins })).toEqual({
                        status: 'not-started',
                        challengeId: 7,
                        cost: 0,
                    });
                    expect(deps.getMemberChallenges).toHaveBeenNthCalledWith(1, 'tok', 'open');
                    expect(deps.getMemberChallenges).toHaveBeenNthCalledWith(2, 'tok', 'upcoming');
                    expect(deps.getBankroll).not.toHaveBeenCalled();
                    expect(spent(deps)).toBe(false);
                },
            );

            test('a challenge that has since started or been joined is in neither list → unavailable', async () => {
                const deps = makeDeps({ getMemberChallenges: lists([{ id: 8 }]) });
                expect((await joinChallengeSingle(7, 'tok', deps, { spendCoins: true })).status).toBe('unavailable');
            });

            test('the id is compared as text', async () => {
                const deps = makeDeps({ getMemberChallenges: lists([{ id: '7' }]) });
                expect((await joinChallengeSingle(7, 'tok', deps)).status).toBe('not-started');
            });

            test('a failed or throwing upcoming call → unavailable, nothing spent', async () => {
                // null: the request failed; the rest: the call threw (an Error, a bare string, nothing at all).
                for (const upcoming of [null, new Error('503'), 'raw', undefined]) {
                    const getMemberChallenges = jest.fn(async (_token, filter) => {
                        if (filter === 'open') return [];
                        if (upcoming !== null) throw upcoming;
                        return upcoming;
                    });
                    const deps = makeDeps({ getMemberChallenges });
                    expect((await joinChallengeSingle(7, 'tok', deps, { spendCoins: true })).status).toBe(
                        'unavailable',
                    );
                    expect(spent(deps)).toBe(false);
                }
                expect(warnings()).toEqual(
                    expect.arrayContaining([
                        'could not list upcoming challenges: 503',
                        'could not list upcoming challenges: raw',
                        'could not list upcoming challenges: undefined',
                    ]),
                );
            });

            test('an open challenge never asks for the upcoming list', async () => {
                const deps = makeDeps({ getMemberChallenges: paid() });
                expect((await joinChallengeSingle(2, 'tok', deps)).status).toBe('needs-confirm');
                expect(deps.getMemberChallenges).toHaveBeenCalledTimes(1);
            });
        });

        test.each([[null], [{}], [{ coins: 'lots' }]])('bankroll %p → balance-unknown, no spend', async (bankroll) => {
            const deps = makeDeps({
                getMemberChallenges: paid(),
                getBankroll: double<'getBankroll'>(async () => bankroll),
            });
            expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toEqual({
                status: 'balance-unknown',
                challengeId: 2,
                cost: 100,
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
        });

        test('not enough coins → skipped-unaffordable with the balance', async () => {
            const deps = makeDeps({ getMemberChallenges: paid(), getBankroll: balance({ coins: 40 }) });
            expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toEqual({
                status: 'skipped-unaffordable',
                challengeId: 2,
                cost: 100,
                coins: 40,
            });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
        });

        test('a free challenge joins without reading the balance', async () => {
            const deps = makeDeps({ getMemberChallenges: openList([{ id: 3, join_coins: 'free' }]) });
            expect(await joinChallengeSingle(3, 'tok', deps, { spendCoins: false })).toEqual({
                status: 'joined',
                challengeId: 3,
                cost: 0,
                imageId: 'imgA',
            });
            expect(deps.getBankroll).not.toHaveBeenCalled();
        });
    });
});

// The native side the app window and the background service share: one stored claims file, and the compare-and-write
// both contexts change it by. `beforeAnswer` runs the other context's change while a call is in flight.
const nativeClaims = (initial: Record<string, unknown> | null = null) => {
    const state = {
        value: initial === null ? null : JSON.stringify(initial),
        beforeAnswer: [] as Array<() => void>,
        saves: 0,
    };
    // `hooked`: the call is the code under test's, in flight while the other context changes the file (the other
    // context's own saves run no hook).
    const casSave = (expected: string | null, data: string, hooked = true): boolean => {
        if (hooked) state.beforeAnswer.shift()?.();
        if (expected === state.value) {
            state.value = data;
            state.saves++;
            sharedPrefs.set('gs_join_state', data);
            return true;
        }
        return false;
    };
    const keys = () => Object.keys(parseJsonObject(state.value ?? '{}')).sort();
    // The other context's own claim of a challenge, made as the code under test makes one: decided on what is stored.
    const claimLikeTheOtherContext = (key: string): boolean => {
        for (let attempt = 0; attempt < 5; attempt++) {
            const current = state.value;
            const claims = parseJsonObject(current ?? '{}');
            if (Object.prototype.hasOwnProperty.call(claims, key)) return false;
            if (
                casSave(
                    current,
                    JSON.stringify({ ...claims, [key]: { unlockedAt: Date.now(), by: 'the other context' } }),
                    false,
                )
            )
                return true;
        }
        return false;
    };
    return { state, casSave, keys, claimLikeTheOtherContext };
};

describe('on the background service, whose claims go through the native bridge', () => {
    const h = globalThis as typeof globalThis & {
        __GS_HEADLESS__?: boolean;
        AndroidHeadlessStore?: AndroidHeadlessStore;
    };
    const bridge = (native: ReturnType<typeof nativeClaims>, over: Partial<AndroidHeadlessStore> = {}) => {
        const compareAndWriteKey = jest.fn((_key: string, expected: string, data: string) =>
            native.casSave(expected === '' ? null : expected, data),
        );
        h.AndroidHeadlessStore = {
            read: () => null,
            write: jest.fn(),
            readKey: () => native.state.value,
            writeKey: jest.fn(() => true),
            compareAndWriteKey,
            ...over,
        };
        return compareAndWriteKey;
    };
    // One service session: the store as a freshly started service builds it.
    const session = () => {
        installHeadlessTestPlatform();
        let store!: RawJsonStore;
        jest.isolateModules(() => {
            store = (require('../../src/ts/core/joinStateStore') as typeof import('../../src/ts/core/joinStateStore'))
                .joinStateStore;
        });
        return store;
    };
    afterEach(() => {
        delete h.AndroidHeadlessStore;
        sharedPrefs.clear();
    });

    test('a claim written in one session is still there when the service starts again', async () => {
        const native = nativeClaims();
        const compareAndWriteKey = bridge(native);
        const first = makeDeps({ joinStateStore: session() });
        expect(await recorded(first, 7, 50)).toBe(true);
        expect(compareAndWriteKey).toHaveBeenCalledWith('gs_join_state', '', expect.stringContaining('unlockedAt'));
        const second = session();
        expect(findClaim(parseJsonObject(second.readRaw() ?? '{}'), 7)).not.toBeNull();
        // The restarted service pays for nothing it already paid for: the claim is found, not written again.
        expect(await recorded(makeDeps({ joinStateStore: second }), 7, 50)).toBe(false);
        expect(native.state.saves).toBe(1);
    });

    test('a claim the bridge refused is not a claim: the unlock is not paid for', async () => {
        const refusing = jest.fn(() => false);
        bridge(nativeClaims(), { compareAndWriteKey: refusing });
        const deps = makeDeps({ joinStateStore: session() });
        expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({
            status: 'failed-no-charge',
            charged: 0,
        });
        expect(refusing).toHaveBeenCalledWith('gs_join_state', '', expect.stringContaining('unlockedAt'));
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('claims that could not be read are not "no claims": nothing is paid for', async () => {
        const compareAndWriteKey = bridge(nativeClaims(), {
            readKey: () => {
                throw new Error('bridge down');
            },
        });
        const deps = makeDeps({ joinStateStore: session() });
        expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({
            status: 'failed-no-charge',
            charged: 0,
        });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(compareAndWriteKey).not.toHaveBeenCalled();
    });

    test('a claim that is there lets the paid join go on: it is the proof the unlock was paid', async () => {
        bridge(nativeClaims({ '3': { unlockedAt: Date.now() } }));
        const deps = makeDeps({ joinStateStore: session() });
        const res = await performJoin(invalid({ id: 3 }), 'tok', deps, 100);
        expect(res.status).toBe('joined');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('the window claims the challenge while the service’s claim is in flight: the service sees it and does not pay', async () => {
        const native = nativeClaims();
        bridge(native);
        native.state.beforeAnswer.push(() => {
            native.claimLikeTheOtherContext('3');
        });
        const deps = makeDeps({ joinStateStore: session() });
        expect(await performJoin(invalid({ id: 3 }), 'tok', deps, 100)).toEqual({ status: 'busy', charged: 0 });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(native.keys()).toEqual(['3']);
    });
});

describe('on the app window, where the background service writes the same claims', () => {
    const h = globalThis as typeof globalThis & { Capacitor?: unknown };
    type JoinStateModule = typeof import('../../src/ts/core/joinStateStore');
    // The window with the plugin over `native` (a build with the service), or without one.
    const appWindow = async (native: ReturnType<typeof nativeClaims> | null) => {
        const compareAndWrite = jest.fn(async (call: { expected: string | null; value: string }) => {
            const saved = native?.casSave(call.expected, call.value) ?? false;
            return { saved, current: saved ? null : (native?.state.value ?? null) };
        });
        h.Capacitor = invalid({
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: native ? { AutoVoteBackground: invalid({ compareAndWrite }) } : {},
        });
        if (native?.state.value) sharedPrefs.set('gs_join_state', native.state.value);
        let mod!: JoinStateModule;
        jest.isolateModules(() => {
            // The shared store's saves reach the plugin through the family's compare-and-write part: a bridge loaded
            // here is fresh per window, so it reads the plugin global this test set. The platform stands before the
            // module loads: the transports it builds are the family's.
            const autovote =
                require('../../src/ts/shells/capacitor/NativeAutovoteBridge') as typeof import('../../src/ts/shells/capacitor/NativeAutovoteBridge');
            installWebviewTestPlatform({
                storage: createWebviewStorage((key, expected, data) => autovote.compareAndWrite(key, expected, data)),
            });
            mod = require('../../src/ts/core/joinStateStore') as JoinStateModule;
        });
        await mod.initializeJoinStateAsync();
        const deps = (over: Partial<JoinDeps> = {}) =>
            makeDeps({ joinStateStore: mod.joinStateStore, refreshJoinState: mod.refreshJoinStateAsync, ...over });
        return { mod, deps, compareAndWrite };
    };
    const paidChallenge = () => invalid<Challenge>({ id: 3 });
    const warnings = () =>
        invalid<LoggerMock>(require('../../src/ts/core/logger'))
            .withCategory()
            .warning.mock.calls.map(([msg]) => msg);
    // What the native side holds is what the service reads: the window's refresh reads it from Preferences.
    const mirror = (native: ReturnType<typeof nativeClaims>) => () => {
        if (native.state.value !== null) sharedPrefs.set('gs_join_state', native.state.value);
    };
    afterEach(() => {
        delete h.Capacitor;
        sharedPrefs.clear();
        failingPrefReads.clear();
    });

    test('the service commits a claim while the window’s change is in flight: the window makes its change again on it, and both survive', async () => {
        const native = nativeClaims({});
        const { deps, compareAndWrite } = await appWindow(native);
        native.state.beforeAnswer.push(() => {
            native.claimLikeTheOtherContext('9');
        });
        expect((await performJoin(paidChallenge(), 'tok', deps(), 100)).status).toBe('joined');
        expect(native.keys()).toEqual(['3', '9']);
        expect(compareAndWrite.mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    test('both contexts try to claim one challenge: the one whose change lands first is the only one that pays', async () => {
        // The window lands first: it pays, and the service, deciding on what is stored, does not.
        const first = nativeClaims({});
        const w1 = await appWindow(first);
        const d1 = w1.deps();
        const joined = await performJoin(paidChallenge(), 'tok', d1, 100);
        expect(joined.status).toBe('joined');
        expect(d1.coinsUnlock).toHaveBeenCalledTimes(1);
        expect(first.claimLikeTheOtherContext('3')).toBe(false);
        // The service lands first (during the window's own change): the window does not pay.
        const second = nativeClaims({});
        const w2 = await appWindow(second);
        second.state.beforeAnswer.push(() => {
            second.claimLikeTheOtherContext('3');
        });
        const d2 = w2.deps();
        expect(await performJoin(paidChallenge(), 'tok', d2, 100)).toEqual({ status: 'busy', charged: 0 });
        expect(d2.coinsUnlock).not.toHaveBeenCalled();
        // The next pass finds the claim and only submits.
        expect((await performJoin(paidChallenge(), 'tok', w2.deps(), 100)).status).toBe('joined');
    });

    test('a claim the other context committed and already joined on is no claim to pay or submit on', async () => {
        const native = nativeClaims({});
        const { deps } = await appWindow(native);
        native.state.beforeAnswer.push(() => {
            native.state.value = JSON.stringify({ '3': { unlockedAt: 1, joinedAt: 2 } });
            sharedPrefs.set('gs_join_state', native.state.value);
        });
        const d = deps();
        expect(await performJoin(paidChallenge(), 'tok', d, 100)).toEqual({
            status: 'failed-no-charge',
            charged: 0,
            reason: 'already-joined',
        });
        expect(d.coinsUnlock).not.toHaveBeenCalled();
        expect(d.submitToChallenge).not.toHaveBeenCalled();
    });

    test('the window pays only after its claim was saved', async () => {
        const native = nativeClaims({});
        const { deps } = await appWindow(native);
        const seen: string[] = [];
        const coinsUnlock = double<'coinsUnlock'>(async () => {
            seen.push(...native.keys());
            return { ok: true };
        });
        expect((await performJoin(paidChallenge(), 'tok', deps({ coinsUnlock }), 100)).status).toBe('joined');
        expect(seen).toEqual(['3']);
    });

    test('a change that fails once and then lands is saved, and one that keeps losing is not: no claim, no charge', async () => {
        const native = nativeClaims({});
        const { deps } = await appWindow(native);
        native.state.beforeAnswer.push(() => {
            native.claimLikeTheOtherContext('8');
        });
        expect((await performJoin(paidChallenge(), 'tok', deps(), 100)).status).toBe('joined');
        expect(native.keys()).toEqual(['3', '8']);
        const losing = nativeClaims({});
        const loser = await appWindow(losing);
        for (let i = 0; i < 6; i++) losing.state.beforeAnswer.push(() => void losing.claimLikeTheOtherContext(`x${i}`));
        const d = loser.deps();
        expect(await performJoin(paidChallenge(), 'tok', d, 100)).toEqual({ status: 'failed-no-charge', charged: 0 });
        expect(d.coinsUnlock).not.toHaveBeenCalled();
        expect(losing.keys()).not.toContain('3');
    });

    test('a plugin that rejects the claim is not a claim: nothing is paid', async () => {
        const { deps } = await appWindow(nativeClaims({}));
        h.Capacitor = invalid({
            isNativePlatform: () => true,
            getPlatform: () => 'android',
            Plugins: { AutoVoteBackground: invalid({ compareAndWrite: jest.fn().mockRejectedValue(new Error('no')) }) },
        });
        const d = deps();
        expect(await performJoin(paidChallenge(), 'tok', d, 100)).toEqual({ status: 'failed-no-charge', charged: 0 });
        expect(d.coinsUnlock).not.toHaveBeenCalled();
    });

    test('a window without the plugin (a build without the service) is the only writer: it saves through Preferences, before it pays', async () => {
        const { deps, mod } = await appWindow(null);
        const seen: string[] = [];
        const coinsUnlock = double<'coinsUnlock'>(async () => {
            seen.push(...Object.keys(parseJsonObject(sharedPrefs.get('gs_join_state') ?? '{}')));
            return { ok: true };
        });
        expect((await performJoin(paidChallenge(), 'tok', deps({ coinsUnlock }), 100)).status).toBe('joined');
        await mod.flushJoinStateWrites();
        expect(seen).toEqual(['3']);
        expect(Object.keys(parseJsonObject(sharedPrefs.get('gs_join_state') ?? '{}'))).toEqual(['3']);
    });

    test('a claim the service committed is what the window’s checks decide on, once they read it again', async () => {
        const withServiceClaim = async () => {
            const native = nativeClaims({});
            const window = await appWindow(native);
            native.claimLikeTheOtherContext('3');
            mirror(native)();
            return window.deps({ getMemberChallenges: openList([{ id: 3, join_coins: 100 }]) });
        };
        // The pass's own claim read sees the service's claim and only submits.
        const pass = await withServiceClaim();
        expect((await runJoinPass('tok', Date.now(), pass)).results).toEqual([{ id: 3, status: 'joined' }]);
        expect(pass.coinsUnlock).not.toHaveBeenCalled();
        const manual = await withServiceClaim();
        expect((await joinChallengeSingle(3, 'tok', manual, { spendCoins: false })).status).toBe('joined');
        expect(manual.coinsUnlock).not.toHaveBeenCalled();
        const retry = await withServiceClaim();
        expect((await performJoin(paidChallenge(), 'tok', retry, 100, { submitOnly: true })).status).toBe('joined');
        expect(retry.coinsUnlock).not.toHaveBeenCalled();
    });

    test('a refresh that fails is not a read of none: a paid decision made on what it could not read refuses', async () => {
        const native = nativeClaims({});
        const { deps } = await appWindow(native);
        failingPrefReads.add('gs_join_state');
        const d = deps({ getMemberChallenges: openList([{ id: 3, join_coins: 100 }]) });
        expect(await performJoin(paidChallenge(), 'tok', d, 100)).toEqual({ status: 'failed-no-charge', charged: 0 });
        expect(await joinChallengeSingle(3, 'tok', d, { spendCoins: true })).toMatchObject({
            status: 'busy',
            cost: 100,
        });
        expect(d.coinsUnlock).not.toHaveBeenCalled();
        // Each refusal says what to do next.
        expect(warnings()).toContain(
            'challenge 3: the saved claims could not be read again — not joining a paid challenge — try again in a moment',
        );
        expect(warnings()).toContain(
            'challenge 3: the saved claims could not be read again — not joining — try again in a moment',
        );
        // A submit on a claim that was read, when the claims cannot be read again: not made.
        const withClaim = nativeClaims({ '3': { unlockedAt: Date.now() } });
        sharedPrefs.set('gs_join_state', withClaim.state.value ?? '');
        failingPrefReads.delete('gs_join_state');
        const w = await appWindow(withClaim);
        const retry = w.deps();
        photoPicker.finalizePick.mockImplementationOnce(() => {
            failingPrefReads.add('gs_join_state');
            return ['imgA'];
        });
        expect(await performJoin(paidChallenge(), 'tok', retry, 100)).toEqual({
            status: 'failed-no-charge',
            charged: 0,
        });
        expect(retry.submitToChallenge).not.toHaveBeenCalled();
        expect(warnings()).toContain(
            'challenge 3: the saved claims could not be read again — not submitting — try again in a moment',
        );
    });

    test('a claim the service committed while the window paid survives the window’s own changes of its claim', async () => {
        const native = nativeClaims({});
        const { deps } = await appWindow(native);
        const noAnswer = double<'coinsUnlock'>(async () => {
            native.claimLikeTheOtherContext('9');
            return { ok: false, raw: null, unclear: true };
        });
        expect((await performJoin(paidChallenge(), 'tok', deps({ coinsUnlock: noAnswer }), 100)).status).toBe(
            'charged-pending-submit',
        );
        expect(native.keys()).toEqual(['3', '9']);
        const refused = nativeClaims({});
        const w = await appWindow(refused);
        const refusal = double<'coinsUnlock'>(async () => {
            refused.claimLikeTheOtherContext('9');
            return { ok: false };
        });
        expect((await performJoin(paidChallenge(), 'tok', w.deps({ coinsUnlock: refusal }), 100)).status).toBe(
            'failed-no-charge',
        );
        expect(refused.keys()).toEqual(['9']);
        const submitting = nativeClaims({});
        const ws = await appWindow(submitting);
        const submit = double<'submitToChallenge'>(async () => {
            submitting.claimLikeTheOtherContext('9');
            return { ok: true };
        });
        expect((await performJoin(paidChallenge(), 'tok', ws.deps({ submitToChallenge: submit }), 100)).status).toBe(
            'joined',
        );
        expect(submitting.keys()).toEqual(['3', '9']);
    });

    test('pruning, made again on what the service saved, lets go of the locks the first try took and keeps none twice', async () => {
        const old = { unlockedAt: Date.now() - 40 * 24 * 3600 * 1000 };
        const text = JSON.stringify({ old, '9': { unlockedAt: Date.now() } });
        // A store whose change is made twice, as a compare-and-set that lost a race does.
        const store: RawJsonStore = {
            readRaw: () => text,
            writeRaw: jest.fn(),
            updateThrough: async (update) => {
                update(text);
                update(text);
                return 'aborted';
            },
        };
        const held = new Set<string>();
        const acquired: string[] = [];
        const released: string[] = [];
        const acquireUnlockLock = jest.fn((id: string | number) => {
            if (id === 'joinstate') return { ok: true, release: () => {} };
            if (held.has(String(id))) return { ok: false, release: () => {} };
            held.add(String(id));
            acquired.push(String(id));
            return {
                ok: true,
                release: () => {
                    held.delete(String(id));
                    released.push(String(id));
                },
            };
        });
        const deps = makeDeps({ joinStateStore: store, acquireUnlockLock });
        await pruneClosedClaims([{ id: 1 }], deps);
        // The second try could take the lock again (the first was let go), and every lock taken is let go once.
        expect(acquired).toEqual(['old', 'old']);
        expect(released).toEqual(['old', 'old']);
        expect(held.size).toBe(0);
    });

    test('the card’s forget and the prune change the claims on what is stored, keeping what the service committed', async () => {
        const native = nativeClaims({ '3': { unlockedAt: Date.now(), unconfirmed: true }, old: { unlockedAt: 1 } });
        const { deps } = await appWindow(native);
        native.state.beforeAnswer.push(() => {
            native.claimLikeTheOtherContext('9');
        });
        expect((await forgetUnconfirmedPayment(3, 'tok', deps())).status).toBe('forgotten');
        expect(native.keys()).toEqual(['9', 'old']);
        native.state.beforeAnswer.push(() => {
            native.claimLikeTheOtherContext('10');
        });
        await pruneClosedClaims([{ id: 1 }], deps());
        expect(native.keys()).toEqual(['10', '9']);
    });
});

describe('runJoinPass — Manual Only', () => {
    const switchOn = () =>
        settings.getEffectiveSetting.mockImplementation((k) => ({ ...DEFAULT_SETTINGS, manualPhotosOnly: true })[k]);
    const paidNotEntered = () =>
        warned().mock.calls.filter(([msg]) => String(msg).includes('already paid for, but no photo is entered'));
    const paidPass = (id: number) =>
        makeDeps({
            getMemberChallenges: openList([{ id, join_coins: 100, type: 'flash' }]),
            joinStateStore: fileWith({ [String(id)]: { unlockedAt: RECENT } }),
        });
    const warned = () => invalid<LoggerMock>(require('../../src/ts/core/logger')).withCategory().warning;

    test('off: the candidate joins as ever, and no warning is written', async () => {
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 21, join_coins: 0, type: 'flash' }]) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([{ id: 21, status: 'joined' }]);
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
        expect(paidNotEntered()).toHaveLength(0);
    });

    test('on: a free candidate is skipped and nothing is submitted', async () => {
        switchOn();
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 22, join_coins: 0, type: 'flash' }]) });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([{ id: 22, status: 'skipped:manual-photos-only' }]);
        expect(res.joined).toBe(0);
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(paidNotEntered()).toHaveLength(0);
    });

    test('on for one title through a rule: only that candidate is skipped', async () => {
        rulesGive((target) => (titleOf(target) === 'Manual' ? { manualPhotosOnly: true } : {}));
        const deps = makeDeps({
            getMemberChallenges: openList([
                { id: 23, join_coins: 0, type: 'flash', title: 'Manual' },
                { id: 24, join_coins: 0, type: 'flash', title: 'Other' },
            ]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([
            { id: 23, status: 'skipped:manual-photos-only' },
            { id: 24, status: 'joined' },
        ]);
    });

    test('an un-joined id the user switched it on for is honoured through the per-id override', async () => {
        settings.getChallengeOverride.mockImplementation((key, id) =>
            key === 'manualPhotosOnly' && id === '25' ? true : null,
        );
        try {
            const deps = makeDeps({
                getMemberChallenges: openList([
                    { id: 25, join_coins: 0, type: 'flash' },
                    { id: 26, join_coins: 0, type: 'flash' },
                ]),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([
                { id: 25, status: 'skipped:manual-photos-only' },
                { id: 26, status: 'joined' },
            ]);
        } finally {
            settings.getChallengeOverride.mockImplementation(() => null);
        }
    });

    test('a join already paid for is not entered either, and the warning names the challenge, once per challenge', async () => {
        switchOn();
        const deps = paidPass(27);
        for (let pass = 0; pass < 3; pass++) {
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 27, status: 'skipped:manual-photos-only' }]);
        }
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        const warnings = paidNotEntered();
        expect(warnings).toHaveLength(1);
        expect(String(warnings[0][0])).toContain('challenge 27');
        expect(String(warnings[0][0])).toContain(
            'from Discover: choose the photo for this challenge (Chosen Photos), then press Join',
        );
        // Another paid challenge gets its own warning.
        await runJoinPass('tok', Date.now(), paidPass(28));
        expect(paidNotEntered()).toHaveLength(2);
    });

    test('a paid candidate no claim on file is skipped without a warning', async () => {
        switchOn();
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 29, join_coins: 100, type: 'flash' }]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([{ id: 29, status: 'skipped:manual-photos-only' }]);
        expect(paidNotEntered()).toHaveLength(0);
    });

    test('with auto-join off for the candidate the switch is never read', async () => {
        settings.getEffectiveSetting.mockImplementation(
            (k) => ({ ...DEFAULT_SETTINGS, autoJoin: false, manualPhotosOnly: true })[k],
        );
        settings.getTitleRules.mockReturnValue([{ title: 'Joinable', autoJoin: true }]);
        rulesGive((target) => (titleOf(target) === 'Joinable' ? { autoJoin: true } : {}));
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 30, join_coins: 0, type: 'flash', title: 'Elsewhere' }]),
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([{ id: 30, status: 'skipped:autojoin-off' }]);
    });
});

describe('join safety — a challenge that is full, or whose unlock price cannot be read, is never joined fresh', () => {
    const FULL = { players: 100, max_players: 100 };
    const fullList = openList([{ id: 1, join_coins: 0, ...FULL }]);
    const priceUnknownList = openList([{ id: 2, join_coins: 0, member: { submit_state: 'join_unlock' } }]);
    const level = () => invalid<LoggerMock>(require('../../src/ts/core/logger')).withCategory();

    test('the auto pass skips a full challenge as skipped:full, never spending', async () => {
        const deps = makeDeps({ getMemberChallenges: fullList });
        expect((await runJoinPass('tok', Date.now(), deps)).results).toEqual([{ id: 1, status: 'skipped:full' }]);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('the auto pass skips an unreadable price as skipped:price-unknown, never spending', async () => {
        const deps = makeDeps({ getMemberChallenges: priceUnknownList });
        expect((await runJoinPass('tok', Date.now(), deps)).results).toEqual([
            { id: 2, status: 'skipped:price-unknown' },
        ]);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('the skip is INFO when a title profile opted the challenge in, DEBUG for the general sweep', async () => {
        await runJoinPass('tok', Date.now(), makeDeps({ getMemberChallenges: fullList }));
        expect(level().debug).toHaveBeenCalledWith(expect.stringContaining('it is full'), null);
        expect(level().info).not.toHaveBeenCalledWith(expect.stringContaining('it is full'), null);

        settings.hasRuleJoinOptIn.mockReturnValue(true);
        await runJoinPass('tok', Date.now(), makeDeps({ getMemberChallenges: fullList }));
        expect(level().info).toHaveBeenCalledWith(expect.stringContaining('it is full'), null);
    });

    test('a non-empty Chosen Photos list for the challenge opts the skip in at INFO too', async () => {
        settings.getChallengeOverride.mockImplementation((key: string) => (key === 'chosenPhotos' ? ['imgA'] : null));
        await runJoinPass('tok', Date.now(), makeDeps({ getMemberChallenges: fullList }));
        expect(level().info).toHaveBeenCalledWith(expect.stringContaining('it is full'), null);
        expect(level().debug).not.toHaveBeenCalledWith(expect.stringContaining('it is full'), null);
    });

    test('a challenge already paid for is still submitted when it is full', async () => {
        const store = fileWith({ '1': { unlockedAt: RECENT } });
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 1, join_coins: 100, ...FULL }]),
            getBankroll: balance({ coins: 0 }),
            joinStateStore: store,
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([{ id: 1, status: 'joined' }]);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['imgA'], 'tok');
    });

    test('the manual join refuses a full challenge with failed-no-charge/full', async () => {
        const deps = makeDeps({ getMemberChallenges: fullList });
        expect(await joinChallengeSingle(1, 'tok', deps)).toEqual({
            status: 'failed-no-charge',
            challengeId: 1,
            cost: 0,
            reason: 'full',
        });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('the manual join refuses an unreadable price with failed-no-charge/price-unknown', async () => {
        const deps = makeDeps({ getMemberChallenges: priceUnknownList });
        expect(await joinChallengeSingle(2, 'tok', deps, { spendCoins: true })).toEqual({
            status: 'failed-no-charge',
            challengeId: 2,
            cost: 0,
            reason: 'price-unknown',
        });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test("the manual retry of an already-paid join (Discover's Retry submit) still submits a full challenge", async () => {
        const store = fileWith({ 4: { unlockedAt: RECENT } });
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 4, join_coins: 100, ...FULL }]),
            joinStateStore: store,
        });
        const res = await joinChallengeSingle(4, 'tok', deps, { spendCoins: true });
        expect(res).toMatchObject({ status: 'joined', challengeId: 4 });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).toHaveBeenCalledWith(4, ['imgA'], 'tok');
    });

    // The exemption holds whatever the listing price says now: a claim on file beats the guard even
    // once join_coins reads 0 (or is gone) — the coins were paid when the price was positive.
    describe('a claim on file beats the guard even at a price of 0 or none', () => {
        test('the auto pass still submits a full challenge whose price has dropped to 0, and logs no skip', async () => {
            const store = fileWith({ '1': { unlockedAt: RECENT } });
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 1, join_coins: 0, ...FULL }]),
                joinStateStore: store,
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 1, status: 'joined' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['imgA'], 'tok');
            expect(level().debug).not.toHaveBeenCalledWith(expect.stringContaining('it is full'), null);
        });

        test('the auto pass still submits a candidate that owes an unlock whose price is unreadable', async () => {
            const store = fileWith({ '2': { unlockedAt: RECENT } });
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 2, join_coins: 0, member: { submit_state: 'join_unlock' } }]),
                joinStateStore: store,
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 2, status: 'joined' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).toHaveBeenCalledWith(2, ['imgA'], 'tok');
        });

        test('the manual join still submits a full challenge whose price has dropped to 0, with no balance read and the claim left', async () => {
            const store = fileWith({ '1': { unlockedAt: RECENT } });
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 1, join_coins: 0, ...FULL }]),
                joinStateStore: store,
            });
            const res = await joinChallengeSingle(1, 'tok', deps, { spendCoins: true });
            expect(res).toMatchObject({ status: 'joined', challengeId: 1, cost: 0 });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.getBankroll).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['imgA'], 'tok');
            // The submit went through, but the claim is not this join's to settle at a 0 price: it stays.
            expect(store.read()).toEqual({ '1': { unlockedAt: RECENT } });
        });

        test('the manual join still submits a challenge that owes an unlock whose price is gone', async () => {
            const store = fileWith({ '5': { unlockedAt: RECENT } });
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 5, member: { submit_state: 'join_unlock' } }]),
                joinStateStore: store,
            });
            const res = await joinChallengeSingle(5, 'tok', deps, { spendCoins: true });
            expect(res).toMatchObject({ status: 'joined', challengeId: 5, cost: 0 });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).toHaveBeenCalledWith(5, ['imgA'], 'tok');
        });

        test.each([
            ['an id-less candidate', openList([{ title: 'NoId', join_coins: 0, ...FULL }])],
            ['a candidate with no claims store', openList([{ id: 6, join_coins: 0, ...FULL }])],
        ])('%s is still refused — there is no claim to beat the guard with', async (_label, list) => {
            const deps = makeDeps({ getMemberChallenges: list, joinStateStore: null });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results[0].status).toBe('skipped:full');
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });

        test('claims that cannot be read again are not read as a claim: the refusal stands', async () => {
            const store = fileWith({ '1': { unlockedAt: RECENT } });
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 1, join_coins: 0, ...FULL }]),
                joinStateStore: store,
                refreshJoinState: jest.fn(async () => false),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 1, status: 'skipped:full' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });

        test('a positive-price candidate whose claims cannot be read again is not read as paid: the join refuses fresh', async () => {
            const store = fileWith({ '1': { unlockedAt: RECENT } });
            const deps = makeDeps({
                getMemberChallenges: openList([{ id: 1, join_coins: 100, type: 'flash' }]),
                getBankroll: balance({ coins: 500 }),
                joinStateStore: store,
                refreshJoinState: jest.fn(async () => false),
            });
            const res = await runJoinPass('tok', Date.now(), deps);
            expect(res.results).toEqual([{ id: 1, status: 'failed-no-charge' }]);
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });
    });
});

describe("the join's photo pick under a failing suggested-photos read", () => {
    test.each([
        ['an Error', new Error('down'), 'down'],
        ['a bare value', 'plain', 'plain'],
    ])(
        'a suggested-photos read that rejects with %s is debug-logged and the pick still succeeds',
        async (_label, thrown, said) => {
            const deps = makeDeps({
                getSuggestedPhotoIds: jest.fn(async () => {
                    throw thrown;
                }),
            });
            const res = await performJoin(invalid({ id: 18 }), 'tok', deps, 0);
            expect(res).toEqual({ status: 'joined', charged: 0, imageId: 'imgA' });
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(invalid<LoggerMock>(require('../../src/ts/core/logger')).withCategory().debug).toHaveBeenCalledWith(
                expect.stringContaining(`could not read the suggested photos for 18: ${said}`),
                null,
            );
        },
    );
});

describe('the spend-path guards on the join list', () => {
    const warned = () => invalid<LoggerMock>(require('../../src/ts/core/logger')).withCategory().warning;
    // A claim whose join went through, old enough for the list to end it.
    const joinedOld = { unlockedAt: RECENT - 7 * 60 * 60 * 1000, joinedAt: RECENT - 7 * 60 * 60 * 1000 };

    test('a clean list still prunes', async () => {
        const store = fileWith({ '7': joinedOld, '12': joinedOld });
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 5 }, { id: 12 }]), joinStateStore: store });
        await pruneClosedClaims([{ id: 5 }, { id: 12 }], deps);
        expect(Object.keys(store.read())).toEqual(['12']);
    });

    test('a list with a row that has no usable id prunes nothing, and says so once per run of such reads', async () => {
        const store = fileWith({ '7': joinedOld });
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 5 }, null]), joinStateStore: store });
        // A clean read that keeps the claim first, so the once-per-run notice is armed for this test.
        await pruneClosedClaims([{ id: 5 }, { id: 7 }], deps);
        warned().mockClear();
        const bad = [{ id: 5 }, null];
        await pruneClosedClaims(bad, deps);
        expect(store.writeRaw).not.toHaveBeenCalled();
        expect(store.read()).toEqual({ '7': joinedOld });
        expect(warned()).toHaveBeenCalledTimes(1);
        expect(warned()).toHaveBeenCalledWith(expect.stringContaining('no usable id'), null);
        // The next consecutive read of a list that cannot prove closure says nothing more.
        await pruneClosedClaims(bad, deps);
        expect(warned()).toHaveBeenCalledTimes(1);
    });

    test('a readable list after a bad one re-arms the skip notice', async () => {
        const store = fileWith({ '7': joinedOld });
        const deps = makeDeps({ getMemberChallenges: openList([{ id: 5 }, null]), joinStateStore: store });
        await pruneClosedClaims([{ id: 5 }], deps);
        await pruneClosedClaims([{ id: 5 }, null], deps);
        await pruneClosedClaims([{ id: 5 }], deps);
        await pruneClosedClaims([{ id: 5 }, null], deps);
        expect(warned()).toHaveBeenCalledTimes(2);
    });

    test('an open-list row with no usable id is not joined and writes no claim', async () => {
        const store = fileWith({});
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 'undefined', title: 'Broken', join_coins: 0, type: 'flash' }]),
            joinStateStore: store,
        });
        const res = await runJoinPass('tok', Date.now(), deps);
        expect(res.results).toEqual([{ id: 'undefined', status: 'failed-no-charge' }]);
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(store.writeRaw).not.toHaveBeenCalled();
        expect(warned()).toHaveBeenCalledWith(expect.stringContaining('no usable id'), null);
    });

    test.each([
        ['null row', null],
        ['no id', { title: 'No id' }],
        ['zero id', { id: 0 }],
        ['negative id', { id: -4 }],
    ])('performJoin refuses a %s before any lock, claim or request', async (_label, row) => {
        const store = fileWith({});
        const deps = makeDeps({ joinStateStore: store });
        const res = await performJoin(invalid(row), 'tok', deps, 0);
        expect(res).toEqual({ status: 'failed-no-charge', charged: 0 });
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(store.writeRaw).not.toHaveBeenCalled();
    });

    test('a claimed paid retry with a fractional join_coins still takes the paid-retry path and submits', async () => {
        // The fresh-guard now refuses a fractional price, but a claim on file beats it: the coins
        // were paid when the price was whole, and only the submit is left.
        const store = fileWith({ '3': { unlockedAt: RECENT } });
        const deps = makeDeps({
            getMemberChallenges: openList([{ id: 3, join_coins: 1.5, type: 'flash' }]),
            getBankroll: balance({ coins: 500 }),
            joinStateStore: store,
        });
        const res = await joinChallengeSingle(3, 'tok', deps);
        expect(res).toMatchObject({ status: 'joined', challengeId: 3 });
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
        expect(store.read()).toEqual({ '3': expect.objectContaining({ joinedAt: expect.any(Number) }) });
    });
});
