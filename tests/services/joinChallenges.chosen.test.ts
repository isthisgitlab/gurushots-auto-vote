/**
 * Join with the user's chosen photos, over the REAL picker and candidate fetch
 * (joinChallenges.test.ts stubs them): the chosen photo is the whole shortlist,
 * Submit Only Chosen Photos skips before any coin is spent, a join whose coins
 * are already spent (or that a person asked for) still picks automatically,
 * and an un-joined challenge reads its own per-id override.
 */

jest.mock('../../src/ts/core/logger', () => {
    const lines: Record<'info' | 'error' | 'debug' | 'success' | 'warning', string[]> = {
        info: [],
        error: [],
        debug: [],
        success: [],
        warning: [],
    };
    const level = {
        info: (m: string) => lines.info.push(m),
        error: (m: string) => lines.error.push(m),
        debug: (m: string) => lines.debug.push(m),
        success: (m: string) => lines.success.push(m),
        warning: (m: string) => lines.warning.push(m),
    };
    // The T-methods render through the real catalog onto the same sink arrays.
    const { renderLogTemplate } = require('../helpers/logTemplate') as typeof import('../helpers/logTemplate');
    const tMethods = {
        infoT: (key: string, params: unknown[]) => lines.info.push(renderLogTemplate(key, params)),
        warningT: (key: string, params: unknown[]) => lines.warning.push(renderLogTemplate(key, params)),
        errorT: (key: string, params: unknown[]) => lines.error.push(renderLogTemplate(key, params)),
    };
    return {
        __lines: lines,
        withCategory: jest.fn(() => ({ ...level, ...tMethods })),
        challengeTag: (c: { id?: string | number } | null) => `challenge ${c?.id}`,
    };
});
// photoStats persists its cache through this store; keep it in memory.
jest.mock('../../src/ts/core/settings/storage', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/settings/storage')>('../../src/ts/core/settings/storage'),
    createJsonStore: () => ({
        readRaw: () => null,
        writeRaw: () => {},
        getFilePath: () => '/tmp/photo-stats.json',
        initializeAsync: async () => {},
    }),
}));
jest.mock('../../src/ts/core/voting/cancellation', () => ({ isCancelled: jest.fn(() => false) }));
// The real library read (api/submissions.ts) runs over this transport: null is a failed request.
jest.mock('../../src/ts/core/api/api-client', () => ({
    makePostRequest: jest.fn(),
    FORM_CONTENT_TYPE: 'application/x-www-form-urlencoded; charset=utf-8',
}));
jest.mock('../../src/ts/core/services/visionVerifier', () => ({
    rankVisually: jest.fn(async (_c: unknown, ids: string[], _e: unknown, want: number) => ids.slice(0, want)),
}));
jest.mock('../../src/ts/core/settings', () => ({
    getEffectiveSetting: jest.fn(() => undefined),
    captureInstallationSettings: jest.fn((keys: string[]) => ({
        ok: true,
        values: Object.fromEntries(keys.map((key) => [key, undefined])),
    })),
    getEffectiveTagSetting: jest.fn(() => []),
    getEffectiveIgnoreTitleWords: jest.fn(() => null),
    getChallengeOverride: jest.fn(() => null),
    getSetting: jest.fn(() => ''),
    getTitleRules: jest.fn(() => []),
    getChallengeProfiles: jest.fn(() => ({})),
    resolveRuleSetting: jest.fn(() => null),
    hasRuleJoinOptIn: jest.fn(() => false),
    rememberOpenChallengeIds: jest.fn(),
    getPoolViewFor: jest.fn(),
    recordPhotoPoolEvents: jest.fn(),
    consumeChosenPhotos: jest.fn(),
}));

import { invalid } from '../helpers/invalid';
import settingsModule = require('../../src/ts/core/settings');
const settings = jest.mocked(settingsModule);
import loggerModule = require('../../src/ts/core/logger');
const lines = invalid<{ __lines: Record<string, string[]> }>(loggerModule).__lines;
import visionModule = require('../../src/ts/core/services/visionVerifier');
const vision = jest.mocked(visionModule);
import type * as joinChallengesModule from '../../src/ts/core/services/joinChallenges';
import type * as apiClientModule from '../../src/ts/core/api/api-client';
import type * as submissionsModule from '../../src/ts/core/api/submissions';
import type * as autoFillModule from '../../src/ts/core/services/autoFill';
import type * as photoStatsModule from '../../src/ts/core/services/photoStats';
import type * as chosenPhotosModule from '../../src/ts/core/services/autoFill/chosenPhotos';
import type * as entryTimesModule from '../../src/ts/core/services/entryTimes';
import type * as entryAgeStoreModule from '../../src/ts/core/entryAgeStore';
import type { PhotoPoolView } from '../../src/ts/core/settings';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import type { PickerPhoto } from '../../src/ts/core/types/photoPicker';
import { platform } from '../../src/ts/core/platform/port';
import type { RawJsonStore } from '../../src/ts/core/types/stores';
import type { JoinDeps } from '../../src/ts/core/services/joinChallenges';
const { performJoin, runJoinPass, joinChallengeSingle, resolveJoinSetting, inFlight } =
    require('../../src/ts/core/services/joinChallenges') as typeof joinChallengesModule;
const { __resetMemberIdCache } = require('../../src/ts/core/services/autoFill') as typeof autoFillModule;
const { forgetChosenPhotosMemory } =
    require('../../src/ts/core/services/autoFill/chosenPhotos') as typeof chosenPhotosModule;

const { withEntryTimes } = require('../../src/ts/core/services/entryTimes') as typeof entryTimesModule;
const { createMemoryEntryAgeLedger } = require('../../src/ts/core/entryAgeStore') as typeof entryAgeStoreModule;

const { makePostRequest } = jest.mocked(require('../../src/ts/core/api/api-client') as typeof apiClientModule);
const { getEligiblePhotos } = require('../../src/ts/core/api/submissions') as typeof submissionsModule;

const photo = (id: string, labels: string[]): PickerPhoto => ({
    id,
    labels,
    upload_date: 1000,
    permission: { allowed: true, message: null },
});

// A themed search ("pink") only finds the pink photos; the unfiltered read gets everything.
const makeLibrary = (library: PickerPhoto[]) =>
    jest.fn(async (_id: string | number, _token: string, options: { search?: string } = {}) =>
        options.search
            ? library.filter((p) => (p.labels ?? []).some((l) => l.toLowerCase() === options.search?.toLowerCase()))
            : library,
    );

const eleven = Array.from({ length: 11 }, (_, i) => photo(`auto-${i}`, ['Pink', 'Flower']));
const CAR = photo('car', ['Car']);

const challenge = (id: number | string = 1) => invalid<Challenge>({ id, title: 'Pink Flowers', url: 'pink-flowers1' });

const makeStore = (initial: string | null = null): RawJsonStore => {
    let s = initial;
    return { readRaw: () => s, writeRaw: (d: string) => (s = d) };
};

const makeDeps = (library: PickerPhoto[] = [...eleven, CAR], over: Record<string, unknown> = {}) =>
    invalid<JoinDeps & { joinStateStore: RawJsonStore }>({
        getMemberChallenges: jest.fn(async () => []),
        getBankroll: jest.fn(async () => ({ coins: 1000 })),
        coinsUnlock: jest.fn(async () => ({ ok: true })),
        submitToChallenge: jest.fn(async () => ({ ok: true })),
        getEligiblePhotos: makeLibrary(library.filter((p) => p.id !== 'car')),
        getEligiblePhotosWalk: jest.fn(async () => ({ items: library, truncated: false, nextStart: library.length })),
        getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-1', userName: 'u' })),
        joinStateStore: makeStore(),
        ...over,
    });

/** The settings a join reads, as the facade would resolve them for the candidate. */
const withSettings = (values: Record<string, unknown>) => {
    settings.getEffectiveSetting.mockImplementation((key) => invalid(values[key]));
    settings.resolveRuleSetting.mockImplementation((key) =>
        Object.prototype.hasOwnProperty.call(values, key) ? { value: values[key] } : null,
    );
};

beforeEach(() => {
    jest.clearAllMocks();
    for (const level of Object.values(lines)) level.length = 0;
    forgetChosenPhotosMemory();
    __resetMemberIdCache();
    inFlight.clear();
    settings.getChallengeOverride.mockReturnValue(null);
    settings.getSetting.mockReturnValue(invalid(''));
    settings.getEffectiveTagSetting.mockReturnValue([]);
    settings.resolveRuleSetting.mockReturnValue(null);
    settings.getPoolViewFor.mockReturnValue(null);
    vision.rankVisually.mockImplementation(async (_c, ids, _e, want) => ids.slice(0, want));
});

describe('Auto-Join for Warming Colors', () => {
    const palette = invalid<Challenge>({
        id: 139387,
        title: 'Warming Colors',
        welcome_message:
            'If you have photos with dominant shades of red, orange and yellow, now is the time to share them.',
    });
    const tank = photo('tank', ['War', 'Tank', 'Military']);
    const warm = photo('sunset', ['Orange', 'Sunset']);
    const taggedTank = { ...tank, labels: ['Red', 'Tank', 'Warming Colors'] };
    const autocompleteTags = new Map([['war', ['war']]]);
    const searchTagAutocomplete: NonNullable<JoinDeps['searchTagAutocomplete']> = async (_token, term) =>
        autocompleteTags.get(term) ?? [];

    beforeEach(() => withSettings({ submitWithoutTagMatch: true }));

    test.each([true, false])('joins with the confirmed warm photo (color tag indexed: %s)', async (indexed) => {
        const photos = [tank, indexed ? warm : photo(warm.id, ['Sunset'])];
        const deps = makeDeps(photos, { searchTagAutocomplete });
        vision.rankVisually.mockImplementation(async (_challenge, ids, _eligible, want, options) => {
            if (!ids.includes(warm.id)) return ids.slice(0, want);
            options.onVisualEvidence?.(new Set([warm.id]));
            return [warm.id];
        });

        expect((await performJoin(palette, 'tok', deps, 0)).status).toBe('joined');
        expect(deps.submitToChallenge).toHaveBeenCalledWith(palette.id, [warm.id], 'tok');
        expect(deps.getEligiblePhotos).toHaveBeenCalledWith(
            palette.id,
            'tok',
            expect.objectContaining({ search: 'orange' }),
        );
    });

    test.each([0, 100])(
        'skips before submitting or unlocking when only the tank is available (cost %i)',
        async (cost) => {
            const deps = makeDeps([tank], { searchTagAutocomplete });

            expect((await performJoin(palette, 'tok', deps, cost)).status).toBe('skipped-no-photo');
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(deps.coinsUnlock).not.toHaveBeenCalled();
            expect(lines.info).toContain(
                `challenge ${palette.id}: Auto-Join skipped. No photo showed confirmed warm colors. Choose a photo in Discover Challenges.`,
            );
        },
    );

    test('checks the untagged sunset with the real verifier after the tagged tank fails', async () => {
        const tankId = 'a'.repeat(32);
        const sunsetId = 'b'.repeat(32);
        const owner = 'f'.repeat(32);
        const photos: PickerPhoto[] = [
            { ...taggedTank, id: tankId, member_id: owner },
            { ...warm, id: sunsetId, member_id: owner, labels: ['Sunset'] },
        ];
        const classifier = jest.fn(async (url: string, prompts: string[]) =>
            prompts.map((label) => ({ label, score: url.includes(sunsetId) ? 0.01 : 0.00001 })),
        );
        const verifier = jest.requireActual<typeof visionModule>('../../src/ts/core/services/visionVerifier');
        const model = platform().assets.visionModel;
        const bundled = jest.spyOn(model, 'bundled').mockResolvedValue(true);
        const transformers = jest
            .spyOn(model, 'loadTransformers')
            .mockResolvedValue(invalid({ env: {}, pipeline: async () => classifier }));
        verifier.__resetForTests();
        try {
            const deps = makeDeps(photos, { rankVisually: verifier.rankVisually });
            expect((await performJoin(palette, 'tok', deps, 0)).imageId).toBe(sunsetId);
            expect(deps.submitToChallenge).toHaveBeenCalledWith(palette.id, [sunsetId], 'tok');
            expect(classifier.mock.calls.map(([url]) => url)).toEqual([
                expect.stringContaining(tankId),
                expect.stringContaining(sunsetId),
            ]);
        } finally {
            verifier.__resetForTests();
            bundled.mockRestore();
            transformers.mockRestore();
        }
    });

    test.each(['no new photo', 'unreadable walk', 'explicit tags'] as const)(
        'skips after an unconfirmed tag hit with %s',
        async (mode) => {
            const getEligiblePhotos = jest.fn(
                async (_id: string | number, _token: string, opts: { search?: string }) => {
                    if (!opts.search && mode === 'unreadable walk') throw new Error('library unavailable');
                    return [taggedTank];
                },
            );
            if (mode === 'explicit tags') settings.getEffectiveTagSetting.mockReturnValue(['red']);
            const deps = makeDeps([taggedTank], { getEligiblePhotos });

            expect((await performJoin(palette, 'tok', deps, 0)).status).toBe('skipped-no-photo');
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(getEligiblePhotos.mock.calls.some(([, , opts]) => !opts.search)).toBe(mode !== 'explicit tags');
        },
    );

    test.each(['chosen', 'manual', 'already paid'] as const)('a %s join can use an unconfirmed photo', async (mode) => {
        if (mode === 'chosen') withSettings({ chosenPhotos: [tank.id] });
        const cost = mode === 'already paid' ? 100 : 0;
        const deps = makeDeps([tank], {
            joinStateStore: makeStore(cost > 0 ? JSON.stringify({ [palette.id]: { unlockedAt: Date.now() } }) : null),
        });

        expect((await performJoin(palette, 'tok', deps, cost, { manual: mode === 'manual' })).status).toBe('joined');
        expect(deps.submitToChallenge).toHaveBeenCalledWith(palette.id, [tank.id], 'tok');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });
});

describe('the chosen photo is the join photo', () => {
    test.each([
        { state: 'truncated', permitted: true, explicitTags: false },
        { state: 'truncated', permitted: false, explicitTags: false },
        { state: 'truncated', permitted: false, explicitTags: true },
        { state: 'failed', permitted: true, explicitTags: false },
        { state: 'complete', permitted: true, explicitTags: false },
    ] as const)(
        'chosen-photo lookup after a $state walk (permitted hit: $permitted, explicit tags: $explicitTags)',
        async ({ state, permitted, explicitTags }) => {
            withSettings({ chosenPhotos: ['car'], chosenPhotosOnly: explicitTags, submitWithoutTagMatch: true });
            if (explicitTags) {
                settings.getEffectiveTagSetting.mockImplementation((key) =>
                    key === 'shouldIncludeTags' ? ['pink'] : [],
                );
            }
            const getEligiblePhotos = jest.fn<
                ReturnType<JoinDeps['getEligiblePhotos']>,
                Parameters<JoinDeps['getEligiblePhotos']>
            >(async (_id, _token, options) => {
                if (options?.search) {
                    return [{ ...photo('weak', ['Pink']), permission: { allowed: permitted } }];
                }
                if (options?.readState && state === 'truncated') options.readState.truncated = true;
                if (options?.readState && state === 'failed' && options.order !== 'default') {
                    options.readState.firstPageFailed = true;
                    return [];
                }
                return [photo('weak', ['Pink'])];
            });
            const deps = makeDeps(undefined, { getEligiblePhotos });
            deps.getEligiblePhotosWalk = invalid(
                jest.fn(async () => ({ items: [CAR], truncated: false, nextStart: 1 })),
            );
            await performJoin(challenge(), 'tok', deps, 0);
            if (explicitTags) expect(getEligiblePhotos.mock.calls[0]?.[2]?.search).toBe('pink');
            expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(state === 'complete' ? 0 : 1);
            if (state !== 'complete') expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['car'], 'tok');
        },
    );

    test('1 chosen photo + 11 on-theme automatic ones: the chosen photo wins, even against a model that prefers another', async () => {
        withSettings({ chosenPhotos: ['car'], submitWithoutTagMatch: true });
        // Whatever the model is asked, it prefers the LAST id it is given — a top-up photo.
        vision.rankVisually.mockImplementation(async (_c, ids) => [ids[ids.length - 1]]);
        const deps = makeDeps();
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res).toEqual({ status: 'joined', charged: 0, imageId: 'car' });
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['car'], 'tok');
        expect(vision.rankVisually).not.toHaveBeenCalled();
        // The themed fetch missed it, so one lookup of the library found it.
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
    });

    test('several chosen photos: the shortlist is the chosen block alone', async () => {
        withSettings({ chosenPhotos: ['auto-3', 'auto-7'], submitWithoutTagMatch: false });
        vision.rankVisually.mockImplementation(async (_c, ids, _e, want, options) =>
            options.skipOnAbstain ? [] : ids.slice(0, want),
        );
        const deps = makeDeps();
        await performJoin(challenge(), 'tok', deps, 0);
        expect(vision.rankVisually).toHaveBeenCalledTimes(1);
        expect([...vision.rankVisually.mock.calls[0][1]].sort()).toEqual(['auto-3', 'auto-7']);
        expect(vision.rankVisually.mock.calls[0][4].skipOnAbstain).toBe(false);
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, [vision.rankVisually.mock.calls[0][1][0]], 'tok');
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });

    test('a chosen photo that cannot be entered leaves the ordinary pick', async () => {
        withSettings({ chosenPhotos: ['car'], submitWithoutTagMatch: true });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: eleven.length })),
        });
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res.status).toBe('joined');
        expect(res.imageId).toMatch(/^auto-/);
    });

    test('a failed lookup of the chosen photo is logged under join and the join goes on', async () => {
        withSettings({ chosenPhotos: ['car'], submitWithoutTagMatch: true });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => Promise.reject(new Error('down'))),
        });
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res.status).toBe('joined');
        expect(lines.debug.some((m) => m.includes('join: could not look for your chosen photos: down'))).toBe(true);
    });

    test.each([true, false])(
        'skips the join when the library is empty or unreadable (unreadable: %s)',
        async (unreadable) => {
            withSettings({ chosenPhotos: ['car'] });
            const getEligiblePhotos = jest.fn<
                ReturnType<JoinDeps['getEligiblePhotos']>,
                Parameters<JoinDeps['getEligiblePhotos']>
            >(async (_id, _token, options) => {
                if (options?.search) return unreadable ? [photo('weak', ['Pink'])] : [];
                if (unreadable && options?.readState) options.readState.firstPageFailed = true;
                return [];
            });
            const deps = makeDeps(undefined, { getEligiblePhotos });
            deps.getEligiblePhotosWalk = invalid(jest.fn(async () => ({ items: [], truncated: false, nextStart: 0 })));
            const res = await performJoin(challenge(), 'tok', deps, 0);
            expect(res).toEqual({ status: 'skipped-no-photo', charged: 0 });
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
            expect(lines.warning.some((message) => message.includes('its first page failed'))).toBe(unreadable);
        },
    );
});

describe('the chosen photos in the order they were picked, on a join', () => {
    test('the first usable photo of the list is the pick, without asking the model', async () => {
        withSettings({
            chosenPhotos: ['auto-7', 'auto-3', 'auto-5'],
            chosenPhotosInOrder: true,
            submitWithoutTagMatch: true,
        });
        const deps = makeDeps();
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res).toEqual({ status: 'joined', charged: 0, imageId: 'auto-7' });
        expect(vision.rankVisually).not.toHaveBeenCalled();
        // Off, the model chooses among the same shortlist.
        withSettings({ chosenPhotos: ['auto-7', 'auto-3', 'auto-5'], submitWithoutTagMatch: true });
        await performJoin(challenge(2), 'tok', makeDeps(), 0);
        expect(vision.rankVisually).toHaveBeenCalledTimes(1);
    });

    test('an unusable photo of the list is skipped for the next one, and a missed one keeps its place', async () => {
        const blocked = { ...photo('blocked', ['Pink']), permission: { allowed: false, message: 'used' } };
        withSettings({ chosenPhotos: ['gone', 'blocked', 'car', 'auto-2'], chosenPhotosInOrder: true });
        const deps = makeDeps([...eleven, CAR, blocked]);
        const res = await performJoin(challenge(), 'tok', deps, 0);
        // The themed fetch holds auto-2 but not the car: the lookup still runs, and the car goes first.
        expect(res).toEqual({ status: 'joined', charged: 0, imageId: 'car' });
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        expect(vision.rankVisually).not.toHaveBeenCalled();
    });

    test('with enough usable photos before it, a missing one is not looked up', async () => {
        withSettings({ chosenPhotos: ['auto-4', 'car'], chosenPhotosInOrder: true });
        const deps = makeDeps();
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res.imageId).toBe('auto-4');
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });

    test('a per-id override of the setting wins on a join', () => {
        settings.getChallengeOverride.mockImplementation((key: string) =>
            invalid({ chosenPhotosInOrder: false }[key] ?? null),
        );
        withSettings({ chosenPhotosInOrder: true });
        expect(resolveJoinSetting('chosenPhotosInOrder', challenge(7))).toBe(false);
        expect(settings.getChallengeOverride).toHaveBeenCalledWith('chosenPhotosInOrder', '7');
    });
});

describe('Submit Only Chosen Photos on a join', () => {
    test('nothing usable: skipped before any coin is spent, and explained once', async () => {
        withSettings({ chosenPhotos: ['gone'], chosenPhotosOnly: true });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: eleven.length })),
        });
        const first = await performJoin(challenge(), 'tok', deps, 50);
        const second = await performJoin(challenge(), 'tok', deps, 50);
        expect(first).toEqual({ status: 'skipped-no-chosen', charged: 0 });
        expect(second.status).toBe('skipped-no-chosen');
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(lines.warning.filter((m) => m.includes('skipped challenge 1'))).toHaveLength(1);
    });

    test('a usable chosen photo is submitted, and a paid unlock happens only after a photo is picked', async () => {
        withSettings({ chosenPhotos: ['car'], chosenPhotosOnly: true });
        const deps = makeDeps();
        const res = await performJoin(challenge(), 'tok', deps, 50);
        expect(res).toEqual({ status: 'joined', charged: 50, imageId: 'car' });
        expect(deps.coinsUnlock).toHaveBeenCalledTimes(1);
        const order = [
            jest.mocked(deps.submitToChallenge).mock.invocationCallOrder[0],
            jest.mocked(deps.coinsUnlock).mock.invocationCallOrder[0],
        ];
        expect(order[1]).toBeLessThan(order[0]);
    });

    test('a join that already unlocked submits an automatic pick — no second coinsUnlock', async () => {
        withSettings({ chosenPhotos: ['gone'], chosenPhotosOnly: true });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: eleven.length })),
            joinStateStore: makeStore(JSON.stringify({ '1': { unlockedAt: Date.now() } })),
        });
        const res = await performJoin(challenge(), 'tok', deps, 50);
        expect(res.status).toBe('joined');
        expect(res.imageId).toMatch(/^auto-/);
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('a free join is not a paid one: a stray marker does not lift Submit Only Chosen Photos for it', async () => {
        withSettings({ chosenPhotos: ['gone'], chosenPhotosOnly: true });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: eleven.length })),
            joinStateStore: makeStore(JSON.stringify({ '1': { unlockedAt: Date.now() } })),
        });
        expect(await performJoin(challenge(), 'tok', deps, 0)).toEqual({ status: 'skipped-no-chosen', charged: 0 });
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('a manual join auto-picks', async () => {
        withSettings({ chosenPhotos: ['gone'], chosenPhotosOnly: true });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: eleven.length })),
            getMemberChallenges: jest.fn(async () => [{ id: 1, join_coins: 0 }]),
        });
        const res = await joinChallengeSingle(1, 'tok', deps);
        expect(res.status).toBe('joined');
        expect(res.imageId).toMatch(/^auto-/);
    });

    test('the automatic pass reports the skip as its own status', async () => {
        withSettings({ autoJoin: true, chosenPhotos: ['gone'], chosenPhotosOnly: true, autoJoinMaxCoins: 0 });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: eleven.length })),
            getMemberChallenges: jest.fn(async () => [{ id: 1, join_coins: 0 }]),
        });
        const pass = await runJoinPass('tok', Date.now(), deps);
        expect(pass.results).toEqual([{ id: 1, status: 'skipped-no-chosen' }]);
        // The open list was remembered so cleanup spares chosen-photo entries for it.
        expect(settings.rememberOpenChallengeIds).toHaveBeenCalledWith([1]);
    });

    test('only candidates that have an id are remembered as open', async () => {
        withSettings({ autoJoin: true, chosenPhotos: ['gone'], chosenPhotosOnly: true });
        const deps = makeDeps(eleven, {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: eleven.length })),
            getMemberChallenges: jest.fn(async () => [{ id: 1, join_coins: 0 }, { title: 'no id' }, null]),
        });
        await runJoinPass('tok', Date.now(), deps);
        expect(settings.rememberOpenChallengeIds).toHaveBeenCalledWith([1]);
    });

    test('an unreadable open list is not remembered', async () => {
        withSettings({ autoJoin: true });
        const deps = makeDeps(undefined, { getMemberChallenges: jest.fn(async () => invalid(null)) });
        await runJoinPass('tok', Date.now(), deps);
        expect(settings.rememberOpenChallengeIds).not.toHaveBeenCalled();
    });
});

describe('a candidate in a scenario phase that draws from a photo pool', () => {
    const view = (over: Partial<PhotoPoolView> = {}): PhotoPoolView => ({
        name: 'Wall',
        only: true,
        inOrder: true,
        ids: ['auto-5', 'auto-2'],
        block: null,
        ...over,
    });
    /** The candidate's own override names the scenario; its progress is in `Wall`'s phase. */
    const inPoolPhase = (pool: PhotoPoolView | null) => {
        settings.getChallengeOverride.mockImplementation((key) => (key === 'scenario' ? 'Queue' : null));
        settings.getPoolViewFor.mockReturnValue(pool);
    };
    /** A submit that goes through the wrapper every real submit does, so what it notes for the pool is observable. */
    const wrapped = (result: { ok: boolean; raw: unknown }) =>
        withEntryTimes(
            {
                submitToChallenge: jest.fn(async () =>
                    invalid<Awaited<ReturnType<JoinDeps['submitToChallenge']>>>(result),
                ),
                swapPhoto: jest.fn(),
            },
            createMemoryEntryAgeLedger(),
        ).submitToChallenge;

    test('the pool photo is the join photo: the first it has left, in order, whatever the join’s own settings say', async () => {
        withSettings({ chosenPhotos: ['auto-1'], submitWithoutTagMatch: true });
        inPoolPhase(view());
        const deps = makeDeps();
        await expect(performJoin(challenge(), 'tok', deps, 0)).resolves.toEqual({
            status: 'joined',
            charged: 0,
            imageId: 'auto-5',
        });
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['auto-5'], 'tok');
        expect(settings.getPoolViewFor).toHaveBeenCalledWith(1, 'Queue');
    });

    test('the scenario is the one a title rule gives the candidate when it has no override of its own', async () => {
        withSettings({ scenario: 'Queue', submitWithoutTagMatch: true });
        settings.getPoolViewFor.mockReturnValue(view({ ids: ['auto-3'] }));
        const deps = makeDeps();
        await performJoin(challenge(), 'tok', deps, 0);
        expect(settings.getPoolViewFor).toHaveBeenCalledWith(1, 'Queue');
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['auto-3'], 'tok');
    });

    test('without only, a pool with photos left ranks them first and the join may still pick another', async () => {
        withSettings({ submitWithoutTagMatch: true });
        inPoolPhase(view({ only: false, inOrder: false, ids: ['car'] }));
        const deps = makeDeps();
        await performJoin(challenge(), 'tok', deps, 0);
        expect(deps.submitToChallenge).toHaveBeenCalledWith(1, ['car'], 'tok');
        inPoolPhase(view({ only: false, inOrder: false, ids: [] }));
        const plain = makeDeps();
        await expect(performJoin(challenge(), 'tok', plain, 0)).resolves.toMatchObject({ status: 'joined' });
        expect(jest.mocked(plain.submitToChallenge).mock.calls[0][1][0]).toMatch(/^auto-/);
    });

    test.each([
        ['pool-exhausted', 'photo pool Wall has no photos left for this phase'],
        ['pool-unbound', 'photo pool Wall is not saved on this account'],
    ] as const)('%s with only blocks the join before any request, and is said once', async (block, wording) => {
        withSettings({ submitWithoutTagMatch: true });
        inPoolPhase(view({ ids: [], block }));
        const deps = makeDeps();
        await expect(performJoin(challenge(), 'tok', deps, 50)).resolves.toEqual({
            status: 'skipped-no-chosen',
            charged: 0,
        });
        await expect(performJoin(challenge(), 'tok', deps, 50)).resolves.toMatchObject({ status: 'skipped-no-chosen' });
        expect(deps.getEligiblePhotos).not.toHaveBeenCalled();
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(makePostRequest).not.toHaveBeenCalled();
        const said = lines.warning.filter((line) => line.includes('photo pool'));
        expect(said).toEqual([`join: skipped challenge 1 — ${wording}`]);
    });

    test('the pool line has a key of its own: it neither hides nor is hidden by the chosen-photo skip line', async () => {
        const noneUsable = () => {
            withSettings({ chosenPhotos: ['gone'], chosenPhotosOnly: true });
            return makeDeps(eleven, {
                getEligiblePhotosWalk: jest.fn(async () => ({ items: eleven, truncated: false, nextStart: 11 })),
            });
        };
        await performJoin(challenge(), 'tok', noneUsable(), 0);
        expect(
            lines.warning.filter((line) => line.includes('every chosen photo') || line.includes('none of your chosen')),
        ).toHaveLength(1);
        inPoolPhase(view({ ids: [], block: 'pool-exhausted' }));
        await performJoin(challenge(), 'tok', makeDeps(), 0);
        expect(lines.warning.filter((line) => line.includes('photo pool'))).toHaveLength(1);
        // And back: the chosen-photo line is still the one it was, not written again.
        inPoolPhase(null);
        await performJoin(challenge(), 'tok', noneUsable(), 0);
        expect(lines.warning.filter((line) => line.includes('none of your chosen'))).toHaveLength(1);
    });

    test('a join the coins are already spent on, or a person asked for, is not held back by the block', async () => {
        withSettings({ submitWithoutTagMatch: true });
        inPoolPhase(view({ ids: [], block: 'pool-exhausted' }));
        const paid = makeDeps(eleven, {
            joinStateStore: makeStore(JSON.stringify({ '1': { unlockedAt: Date.now() } })),
        });
        await expect(performJoin(challenge(), 'tok', paid, 50)).resolves.toMatchObject({ status: 'joined' });
        expect(paid.coinsUnlock).not.toHaveBeenCalled();
        const manual = makeDeps(eleven, { getMemberChallenges: jest.fn(async () => [{ id: 1, join_coins: 0 }]) });
        await expect(joinChallengeSingle(1, 'tok', manual)).resolves.toMatchObject({ status: 'joined' });
    });

    test('a candidate whose scenario is in no pool phase, or has none, joins as it always did', async () => {
        withSettings({ submitWithoutTagMatch: true });
        inPoolPhase(null);
        const deps = makeDeps();
        await expect(performJoin(challenge(), 'tok', deps, 0)).resolves.toMatchObject({ status: 'joined' });
        settings.getChallengeOverride.mockReturnValue(null);
        settings.getPoolViewFor.mockClear();
        await performJoin(challenge(), 'tok', makeDeps(), 0);
        expect(settings.getPoolViewFor).not.toHaveBeenCalled();
    });

    test('a confirmed join consumes its pool photo, once', async () => {
        withSettings({ submitWithoutTagMatch: true });
        inPoolPhase(view());
        const deps = makeDeps(undefined, { submitToChallenge: wrapped({ ok: true, raw: { success: true } }) });
        await expect(performJoin(challenge(), 'tok', deps, 0)).resolves.toMatchObject({
            status: 'joined',
            imageId: 'auto-5',
        });
        expect(settings.recordPhotoPoolEvents).toHaveBeenCalledTimes(1);
        expect(settings.recordPhotoPoolEvents).toHaveBeenCalledWith(1, { consume: ['auto-5'], reserve: [] });
    });

    test('a paid join whose submit got no answer reserves its pool photo; one the server refused does not', async () => {
        withSettings({ submitWithoutTagMatch: true });
        inPoolPhase(view());
        const unclear = makeDeps(undefined, { submitToChallenge: wrapped({ ok: false, raw: null }) });
        await expect(performJoin(challenge(), 'tok', unclear, 50)).resolves.toMatchObject({
            status: 'charged-pending-submit',
        });
        expect(settings.recordPhotoPoolEvents).toHaveBeenCalledWith(1, { consume: [], reserve: ['auto-5'] });
        settings.recordPhotoPoolEvents.mockClear();
        inFlight.clear();
        const refused = makeDeps(undefined, { submitToChallenge: wrapped({ ok: false, raw: { success: false } }) });
        await performJoin(challenge(), 'tok', refused, 0);
        expect(settings.recordPhotoPoolEvents).not.toHaveBeenCalled();
    });
});

describe('a photo library that cannot be read is not an empty one (the real read, over a failing transport)', () => {
    const owed = JSON.stringify({ 'member-1:1': { unlockedAt: Date.now() } });
    const paidRetry = (items: unknown) => {
        makePostRequest.mockResolvedValue(items === null ? null : { items });
        return makeDeps(eleven, { getEligiblePhotos, joinStateStore: makeStore(owed) });
    };

    test('coins already spent: a failed request is the ordinary pending-submit (Retry helps), with no reason', async () => {
        const deps = paidRetry(null);
        expect(await performJoin(challenge(), 'tok', deps, 50)).toEqual({
            status: 'charged-pending-submit',
            charged: 0,
        });
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(deps.coinsUnlock).not.toHaveBeenCalled();
    });

    test('coins already spent: a payload with no photo list reads the same', async () => {
        makePostRequest.mockResolvedValue({ nope: true });
        const deps = makeDeps(eleven, { getEligiblePhotos, joinStateStore: makeStore(owed) });
        expect((await performJoin(challenge(), 'tok', deps, 50)).reason).toBeUndefined();
    });

    test('coins already spent: a library that was read and holds nothing eligible is "no photo"', async () => {
        const deps = paidRetry([]);
        expect(await performJoin(challenge(), 'tok', deps, 50)).toEqual({
            status: 'charged-pending-submit',
            charged: 0,
            reason: 'no-photo',
        });
    });

    test('nothing spent: either way it is a skip, and the failed read is logged', async () => {
        for (const items of [null, []]) {
            makePostRequest.mockResolvedValue(items === null ? null : { items });
            const deps = makeDeps(eleven, { getEligiblePhotos });
            expect(await performJoin(challenge(), 'tok', deps, 0)).toEqual({ status: 'skipped-no-photo', charged: 0 });
        }
        expect(lines.warning.some((m) => m.includes('could not read your photo library'))).toBe(true);
    });

    test('one failed attempt is not enough: the default-order read that does return photos is used', async () => {
        makePostRequest.mockResolvedValueOnce(null).mockResolvedValue({ items: eleven });
        const deps = makeDeps(eleven, { getEligiblePhotos });
        expect((await performJoin(challenge(), 'tok', deps, 0)).status).toBe('joined');
    });
});

describe("resolveJoinSetting reads the candidate's own override for the chosen keys only", () => {
    test('a per-id override wins, including an explicit empty list and an off flag', () => {
        settings.getChallengeOverride.mockImplementation((key: string) =>
            invalid({ chosenPhotos: [], chosenPhotosOnly: false }[key] ?? null),
        );
        withSettings({ chosenPhotos: ['from-rule'], chosenPhotosOnly: true });
        expect(resolveJoinSetting('chosenPhotos', challenge(7))).toEqual([]);
        expect(resolveJoinSetting('chosenPhotosOnly', challenge(7))).toBe(false);
        expect(settings.getChallengeOverride).toHaveBeenCalledWith('chosenPhotos', '7');
    });

    test('without an override it falls through to the rules and the global value', () => {
        withSettings({ chosenPhotos: ['from-rule'] });
        expect(resolveJoinSetting('chosenPhotos', challenge(7))).toEqual(['from-rule']);
        settings.resolveRuleSetting.mockReturnValue(null);
        settings.getEffectiveSetting.mockReturnValue(invalid(['global']));
        expect(resolveJoinSetting('chosenPhotos', challenge(7))).toEqual(['global']);
    });

    test('every other key resolves as before and never reads the override layer', () => {
        settings.getChallengeOverride.mockReturnValue(invalid('override'));
        withSettings({ autoJoinMaxCoins: 42 });
        expect(resolveJoinSetting('autoJoinMaxCoins', challenge(7))).toBe(42);
        expect(settings.getChallengeOverride).not.toHaveBeenCalled();
    });

    test('a candidate without an id has no override layer', () => {
        withSettings({ chosenPhotos: ['from-rule'] });
        expect(resolveJoinSetting('chosenPhotos', invalid({ title: 'x' }))).toEqual(['from-rule']);
        expect(settings.getChallengeOverride).not.toHaveBeenCalled();
    });
});

describe("GuruShots' suggested photos as a join-pick tiebreak", () => {
    test('a suggested photo is picked above equally theme-matched ones', async () => {
        const getSuggestedPhotoIds = jest.fn(async (_token: string, challengeId: string | number) =>
            String(challengeId) === '1' ? ['auto-7'] : [],
        );
        const deps = makeDeps([...eleven, CAR], { getSuggestedPhotoIds });
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res).toEqual({ status: 'joined', charged: 0, imageId: 'auto-7' });
        expect(getSuggestedPhotoIds).toHaveBeenCalledWith('tok', 1);
    });

    test('without the dep the pick is what it always was', async () => {
        const deps = makeDeps();
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res).toEqual({ status: 'joined', charged: 0, imageId: 'auto-0' });
    });

    test('a failed read of the suggestions is logged and the join picks as usual', async () => {
        const deps = makeDeps(eleven, {
            getSuggestedPhotoIds: jest.fn(async () => Promise.reject(new Error('down'))),
        });
        const res = await performJoin(challenge(), 'tok', deps, 0);
        expect(res.status).toBe('joined');
        expect(res.imageId).toMatch(/^auto-/);
        expect(lines.debug.some((m) => m.includes('could not read the suggested photos for 1: down'))).toBe(true);
    });
});

describe('the votes a join weighs', () => {
    const photoStats = require('../../src/ts/core/services/photoStats') as typeof photoStatsModule;
    type ImageData = NonNullable<JoinDeps['getImageData']>;
    const record = (votes: number): Awaited<ReturnType<ImageData>> => ({ votes, views: 1, achievements: [] });

    /** A model that asks for the votes of everything it is shown, and keeps what it was told. */
    const askingModel = (answers: Array<Map<string, { votes: number; statsKnown: boolean }>>) =>
        vision.rankVisually.mockImplementation(async (_c, ids, _e, want, options) => {
            answers.push(await options.loadVotes(ids));
            return ids.slice(0, want);
        });

    beforeEach(() => {
        photoStats.__resetForTests();
    });

    test('are read through getImageData with the join’s token, and handed to the visual check with the tier values', async () => {
        withSettings({ submitWithoutTagMatch: true });
        const answers: Array<Map<string, { votes: number; statsKnown: boolean }>> = [];
        askingModel(answers);
        const getImageData = jest.fn<ReturnType<ImageData>, Parameters<ImageData>>(async () => record(250));
        const res = await performJoin(challenge(), 'tok-join', makeDeps(undefined, { getImageData }), 0);
        expect(res.status).toBe('joined');
        expect(getImageData).toHaveBeenCalledTimes(11);
        for (const [, token] of getImageData.mock.calls) expect(token).toBe('tok-join');
        expect(answers[0].get('auto-0')).toEqual({ votes: 250, statsKnown: true });
        const options = vision.rankVisually.mock.calls[0][4];
        expect([...options.jointInputs.keys()].sort()).toEqual(eleven.map((p) => String(p.id)).sort());
        expect(options.jointInputs.get('auto-0')).toMatchObject({ themeMatch: true, suggested: false });
    });

    test('are unknown, not zero, when the join has no getImageData', async () => {
        withSettings({ submitWithoutTagMatch: true });
        const answers: Array<Map<string, { votes: number; statsKnown: boolean }>> = [];
        askingModel(answers);
        await performJoin(challenge(), 'tok', makeDeps(), 0);
        expect(answers[0].get('auto-0')).toEqual({ votes: 0, statsKnown: false });
    });

    test('a join in mock mode reads them but its ids never reach the stats cache; a real join caches them', async () => {
        withSettings({ submitWithoutTagMatch: true });
        askingModel([]);
        settings.getSetting.mockImplementation((key) => invalid(key === 'mock'));
        const mockRead = jest.fn<ReturnType<ImageData>, Parameters<ImageData>>(async () => record(10));
        await performJoin(challenge(), 'tok', makeDeps(undefined, { getImageData: mockRead }), 0);
        expect(mockRead).toHaveBeenCalled();
        // Nothing was cached: asking again still has to look the photo up.
        const again = jest.fn<ReturnType<ImageData>, Parameters<ImageData>>(async () => record(10));
        await photoStats.enrichCandidates([photo('auto-0', ['Pink'])], 'tok', { getImageData: again });
        expect(again).toHaveBeenCalledTimes(1);

        photoStats.__resetForTests();
        settings.getSetting.mockReturnValue(invalid(''));
        await performJoin(challenge(2), 'tok', makeDeps(undefined, { getImageData: mockRead }), 0);
        const cached = jest.fn<ReturnType<ImageData>, Parameters<ImageData>>(async () => record(10));
        await photoStats.enrichCandidates([photo('auto-0', ['Pink'])], 'tok', { getImageData: cached });
        expect(cached).not.toHaveBeenCalled();
    });

    test('each pick has a lookup budget of its own: a failing endpoint stops after one chunk, and the pass keeps its lookups', async () => {
        withSettings({ submitWithoutTagMatch: true });
        askingModel([]);
        const failing = jest.fn<ReturnType<ImageData>, Parameters<ImageData>>(async () => null);
        await performJoin(challenge(), 'tok', makeDeps(undefined, { getImageData: failing }), 0);
        // One chunk of five starts together; the breaker (three failures in a row) then stops the other six.
        expect(failing).toHaveBeenCalledTimes(5);
        // The voting pass's own budget and breaker are untouched, so a later challenge's contested ties still resolve.
        const working = jest.fn<ReturnType<ImageData>, Parameters<ImageData>>(async () => record(5));
        await photoStats.enrichCandidates([photo('later', ['Pink'])], 'tok', { getImageData: working });
        expect(working).toHaveBeenCalledTimes(1);
        // The next join starts from a fresh budget.
        const next = jest.fn<ReturnType<ImageData>, Parameters<ImageData>>(async () => record(5));
        await performJoin(challenge(3), 'tok', makeDeps(undefined, { getImageData: next }), 0);
        expect(next).toHaveBeenCalled();
    });
});
