/**
 * Tests for services/currencyActions.ts — the live re-check before every
 * spend and the swap replacement pick (runs the real fill ranking pipeline
 * against a stubbed API strategy).
 */

import logger = require('../../src/ts/core/logger');
import type * as autoFillModule from '../../src/ts/core/services/autoFill';
import type * as currencyActionsModule from '../../src/ts/core/services/currencyActions';
import type * as swapBackStoreModule from '../../src/ts/core/swapBackStore';
import type { ActionResult, Challenge, MemberBoost, MemberRanking } from '../../src/ts/core/types/gurushots';
import type * as settingsModule from '../../src/ts/core/settings';
import { invalid } from '../helpers/invalid';
const { __resetMemberIdCache } = require('../../src/ts/core/services/autoFill') as typeof autoFillModule;
const { unlockBoostWithKey, previewSwap, swapEntry, fillExposure } =
    require('../../src/ts/core/services/currencyActions') as typeof currencyActionsModule;

const NOW = () => Math.floor(Date.now() / 1000);

// A settings facade with no per-challenge tag rules: previewSwap reads only these two.
const noSettings = invalid<typeof settingsModule>({
    getEffectiveTagSetting: () => undefined,
    getEffectiveSetting: () => undefined,
});
const FULL = { keys: 2, swaps: 2, fills: 2, coins: 0 };

// A partial challenge (no entries/players counts): the spend checks never read those.
type FixtureChallenge = Challenge & { member: { boost: MemberBoost; ranking: MemberRanking } };
const makeChallenge = (overrides: object = {}) =>
    invalid<FixtureChallenge>({
        id: 555,
        title: 'Anything Goes',
        start_time: NOW() - 3600,
        close_time: NOW() + 3600,
        boost_enable: true,
        swap_enable: true,
        swap_locked: false,
        fill_enable: true,
        fill_locked: false,
        member: {
            boost: { state: 'LOCKED', timeout: null },
            ranking: {
                exposure: { exposure_factor: 50 },
                entries: [
                    { id: 'entered', member_id: 'mem1' },
                    { id: 'old', member_id: 'mem1' },
                ],
                swaps: [{ id: 'swapped-before' }],
            },
        },
        ...overrides,
    });

const photo = (id: string, votes: number, labels: string[] = []) => ({
    id,
    member_id: 'mem1',
    votes,
    views: votes,
    upload_date: NOW() - votes,
    labels,
    permission: { allowed: true, message: null },
});

const stubStrategy = ({
    challenge = makeChallenge(),
    bankroll = FULL,
    library = [],
    overrides = {},
}: {
    challenge?: FixtureChallenge | null;
    bankroll?: typeof FULL | null;
    library?: Array<ReturnType<typeof photo>>;
    overrides?: object;
} = {}) => ({
    getActiveChallenges: jest.fn().mockResolvedValue({ challenges: challenge ? [challenge] : [] }),
    getBankroll: jest.fn().mockResolvedValue(bankroll),
    getEligiblePhotos: jest.fn().mockResolvedValue(library),
    getEligiblePhotosWalk: jest.fn().mockResolvedValue({ items: [], truncated: false, nextStart: 0 }),
    getImageData: jest.fn().mockResolvedValue(null),
    searchTagAutocomplete: jest.fn().mockResolvedValue([]),
    getCurrentMemberProfile: jest.fn().mockResolvedValue({ id: 'mem1', userName: 'u' }),
    keyUnlock: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
    swapPhoto: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
    exposureAutofill: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
    ...overrides,
});

beforeEach(() => {
    jest.clearAllMocks();
    __resetMemberIdCache();
});

describe('live re-check (shared by every spend)', () => {
    test('spends when the live state allows it', async () => {
        const strategy = stubStrategy();
        const result = await unlockBoostWithKey(555, 'tok', { strategy, logger });
        expect(result).toEqual({ ok: true, outcome: 'ok' });
        expect(strategy.keyUnlock).toHaveBeenCalledWith(555, 'tok');
    });

    test('a good read that does not list the challenge → not-available, nothing spent', async () => {
        const strategy = stubStrategy({ challenge: null });
        expect(await unlockBoostWithKey(555, 'tok', { strategy, logger })).toEqual({
            ok: false,
            outcome: 'not-available',
        });
        expect(strategy.keyUnlock).not.toHaveBeenCalled();
    });

    test('a failed challenge read → api-failed (not not-available), nothing spent', async () => {
        for (const response of [null, { challenges: [], fetchFailed: true }, {}]) {
            const strategy = stubStrategy();
            strategy.getActiveChallenges = jest.fn().mockResolvedValue(response);
            expect(await unlockBoostWithKey(555, 'tok', { strategy, logger })).toEqual({
                ok: false,
                outcome: 'api-failed',
            });
            expect(strategy.keyUnlock).not.toHaveBeenCalled();
        }
    });

    test('already unlocked (repeat request) → not-available, nothing spent', async () => {
        const challenge = makeChallenge();
        challenge.member.boost.state = 'AVAILABLE_KEY';
        const strategy = stubStrategy({ challenge });
        expect((await unlockBoostWithKey(555, 'tok', { strategy, logger })).outcome).toBe('not-available');
        expect(strategy.keyUnlock).not.toHaveBeenCalled();
    });

    test('unreadable bankroll → balance-unknown, nothing spent', async () => {
        const strategy = stubStrategy({ bankroll: null });
        expect((await fillExposure(555, 'tok', { strategy, logger })).outcome).toBe('balance-unknown');
        expect(strategy.exposureAutofill).not.toHaveBeenCalled();
    });

    test('stale balance: UI thought fills > 0, live balance is 0 → no-balance', async () => {
        const strategy = stubStrategy({ bankroll: { ...FULL, fills: 0 } });
        expect((await fillExposure(555, 'tok', { strategy, logger })).outcome).toBe('no-balance');
        expect(strategy.exposureAutofill).not.toHaveBeenCalled();
    });

    test('server rejection → api-failed', async () => {
        const strategy = stubStrategy({
            overrides: { keyUnlock: jest.fn().mockResolvedValue({ ok: false, raw: { success: false } }) },
        });
        expect((await unlockBoostWithKey(555, 'tok', { strategy, logger })).outcome).toBe('api-failed');
    });
});

describe('marked and prune-unsafe reads refuse the spend', () => {
    test('a marked challenge → data-incomplete, nothing spent', async () => {
        const strategy = stubStrategy({ challenge: makeChallenge({ dataIssues: ['start_time'] }) });
        expect(await unlockBoostWithKey(555, 'tok', { strategy, logger })).toEqual({
            ok: false,
            outcome: 'data-incomplete',
        });
        expect(strategy.keyUnlock).not.toHaveBeenCalled();
    });

    test('a swap refuses a marked challenge before its entry checks', async () => {
        const strategy = stubStrategy({ challenge: makeChallenge({ dataIssues: ['ranking.entries'] }) });
        expect((await swapEntry(555, 'entered', 'fresh', 'tok', { strategy, logger })).outcome).toBe('data-incomplete');
        expect(strategy.swapPhoto).not.toHaveBeenCalled();
    });

    test('a challenge missing from a prune-unsafe read is data-incomplete, not not-available', async () => {
        const strategy = stubStrategy();
        strategy.getActiveChallenges = jest.fn().mockResolvedValue({ challenges: [], pruneUnsafe: true });
        expect(await unlockBoostWithKey(555, 'tok', { strategy, logger })).toEqual({
            ok: false,
            outcome: 'data-incomplete',
        });
        expect(strategy.keyUnlock).not.toHaveBeenCalled();
    });

    test('a challenge sent without an entries key is not marked, so the spend proceeds', async () => {
        // entries is documented optional: its absence never marks (it reads as
        // no entries), so the spend goes ahead instead of refusing.
        const challenge = makeChallenge();
        delete (challenge.member.ranking as { entries?: unknown }).entries;
        const strategy = stubStrategy({ challenge });
        expect(await unlockBoostWithKey(555, 'tok', { strategy, logger })).toEqual({ ok: true, outcome: 'ok' });
        expect(strategy.keyUnlock).toHaveBeenCalledTimes(1);
    });

    test('an unanswered swap whose settling re-read is marked stays unclear', async () => {
        // The spend sees a clean challenge; between the spend and the settle the mark lands.
        const strategy = stubStrategy();
        strategy.swapPhoto = jest.fn().mockResolvedValue({ ok: false, raw: null, unclear: true });
        strategy.getActiveChallenges = jest
            .fn()
            .mockResolvedValueOnce({ challenges: [makeChallenge()] })
            .mockResolvedValueOnce({ challenges: [makeChallenge({ dataIssues: ['close_time'] })] });
        expect(await swapEntry(555, 'entered', 'fresh', 'tok', { strategy, logger })).toEqual({
            ok: false,
            outcome: 'unclear',
        });
        // The spend was sent exactly once — never retried, never read as failed.
        expect(strategy.swapPhoto).toHaveBeenCalledTimes(1);
    });
});

describe('fillExposure', () => {
    test('sends the profile member id', async () => {
        const strategy = stubStrategy();
        await fillExposure(555, 'tok', { strategy, logger });
        expect(strategy.exposureAutofill).toHaveBeenCalledWith(555, 'mem1', 'tok');
    });

    test('falls back to the entry member_id when the profile lookup fails', async () => {
        const strategy = stubStrategy({ overrides: { getCurrentMemberProfile: jest.fn().mockResolvedValue(null) } });
        await fillExposure(555, 'tok', { strategy, logger });
        expect(strategy.exposureAutofill).toHaveBeenCalledWith(555, 'mem1', 'tok');
    });
});

describe('previewSwap', () => {
    test('picks the next-ranked alternative when the top-ranked photos are all excluded', async () => {
        // The two most popular photos are another entered one and the photo
        // being replaced — ranking must reach past them.
        const library = [photo('entered', 900), photo('old', 700), photo('fresh', 10)];
        const strategy = stubStrategy({ library });
        const result: { ok: boolean; candidate?: unknown } = await previewSwap(555, 'old', 'tok', {
            strategy,
            logger,
            settings: noSettings,
        });
        expect(result).toEqual({ ok: true, outcome: 'ok', candidate: { id: 'fresh', member_id: 'mem1' } });
        expect(strategy.getEligiblePhotos).toHaveBeenCalledWith(555, 'tok', expect.objectContaining({ usage: 'swap' }));
    });

    test('a photo swapped out earlier stays a candidate', async () => {
        const library = [photo('entered', 900), photo('swapped-before', 800), photo('old', 700), photo('fresh', 10)];
        const strategy = stubStrategy({ library });
        const result: { ok: boolean; candidate?: unknown } = await previewSwap(555, 'old', 'tok', {
            strategy,
            logger,
            settings: noSettings,
        });
        expect(result.candidate).toEqual({ id: 'swapped-before', member_id: 'mem1' });
    });

    test('excludeSwapped skips photos swapped out earlier (the automatic swap)', async () => {
        const library = [photo('entered', 900), photo('swapped-before', 800), photo('old', 700), photo('fresh', 10)];
        const strategy = stubStrategy({ library });
        const result: { ok: boolean; candidate?: unknown } = await previewSwap(
            555,
            'old',
            'tok',
            { strategy, logger, settings: noSettings },
            { excludeSwapped: true },
        );
        expect(result.candidate).toEqual({ id: 'fresh', member_id: 'mem1' });
    });

    test('no different photo → no-alternative', async () => {
        const strategy = stubStrategy({ library: [photo('entered', 5), photo('old', 4)] });
        expect((await previewSwap(555, 'old', 'tok', { strategy, logger, settings: noSettings })).outcome).toBe(
            'no-alternative',
        );
    });

    test('entry no longer entered → not-available', async () => {
        const strategy = stubStrategy({ library: [photo('fresh', 1)] });
        expect((await previewSwap(555, 'gone', 'tok', { strategy, logger, settings: noSettings })).outcome).toBe(
            'not-available',
        );
    });

    test('member_id falls back to the replaced entry when the library row lacks it', async () => {
        const row = { ...photo('fresh', 1) };
        delete (row as { member_id?: string }).member_id;
        const strategy = stubStrategy({ library: [row] });
        const result: { ok: boolean; candidate?: unknown } = await previewSwap(555, 'old', 'tok', {
            strategy,
            logger,
            settings: noSettings,
        });
        expect(result.candidate).toEqual({ id: 'fresh', member_id: 'mem1' });
    });
});

describe('previewSwap and the Chosen Photos settings', () => {
    const chosenSettings = ({ chosen, only = false }: { chosen: string[]; only?: boolean }) =>
        invalid<typeof settingsModule>({
            getEffectiveTagSetting: () => undefined,
            getEffectiveSetting: (key: string) => {
                if (key === 'chosenPhotos') return chosen;
                if (key === 'chosenPhotosOnly') return only;
                return undefined;
            },
        });
    const recordingLogger = () => {
        const lines: string[] = [];
        const cat = {
            info: (message: string) => lines.push(message),
            warning: () => {},
            success: () => {},
            error: () => {},
            debug: () => {},
        };
        const recording = invalid<typeof logger>({
            ...logger,
            withCategory: () => cat,
            challengeTag: () => '[Challenge 555]',
        });
        return { recording, lines };
    };
    const library = () => [photo('entered', 900), photo('old', 700), photo('fresh', 10)];

    test('a chosen photo the themed search misses is found through the strategy library walk', async () => {
        const strategy = stubStrategy({
            challenge: makeChallenge({ title: 'Clouds' }),
            library: [photo('entered', 900), photo('old', 700), photo('fresh', 10, ['Clouds'])],
        });
        strategy.getEligiblePhotosWalk.mockResolvedValue({ items: [photo('car', 1)], truncated: false, nextStart: 1 });
        const result = await previewSwap(555, 'old', 'tok', {
            strategy,
            logger,
            settings: chosenSettings({ chosen: ['car'] }),
        });
        expect(result).toEqual({ ok: true, outcome: 'ok', candidate: { id: 'car', member_id: 'mem1' } });
        expect(strategy.getEligiblePhotosWalk).toHaveBeenCalledWith(
            555,
            'tok',
            expect.objectContaining({ usage: 'swap' }),
        );
    });

    test('enforceChosenOnly with Submit Only on and no chosen photo left → no-alternative and one log line', async () => {
        const strategy = stubStrategy({ library: library() });
        const { recording, lines } = recordingLogger();
        const result = await previewSwap(
            555,
            'old',
            'tok',
            { strategy, logger: recording, settings: chosenSettings({ chosen: ['entered'], only: true }) },
            { enforceChosenOnly: true },
        );
        expect(result).toEqual({ ok: false, outcome: 'no-alternative' });
        expect(lines).toEqual([
            'swap: Submit Only Chosen Photos is on and no chosen photo is left for [Challenge 555]. Add photos to Chosen Photos or turn Submit Only off',
        ]);
    });

    test('enforceChosenOnly with chosen photos unentered but none usable → no-alternative and the Submit Only line', async () => {
        const refused = { ...photo('mine', 1), permission: { allowed: false, message: null } };
        const strategy = stubStrategy({ library: [...library(), refused] });
        strategy.getEligiblePhotosWalk.mockResolvedValue({ items: [refused], truncated: false, nextStart: 1 });
        const { recording, lines } = recordingLogger();
        const result = await previewSwap(
            555,
            'old',
            'tok',
            { strategy, logger: recording, settings: chosenSettings({ chosen: ['mine'], only: true }) },
            { enforceChosenOnly: true },
        );
        expect(result).toEqual({ ok: false, outcome: 'no-alternative' });
        expect(lines).toContain(
            'swap: Submit Only Chosen Photos is on and no chosen photo is left for [Challenge 555]. Add photos to Chosen Photos or turn Submit Only off',
        );
        // An empty pick ends before the visual check, which has nothing to reorder.
        expect(lines.filter((line) => line.startsWith('Visual check'))).toEqual([]);
    });

    test('the automatic swap never brings back a swapped-out chosen photo, so it ends without a walk', async () => {
        const strategy = stubStrategy({ library: [...library(), photo('swapped-before', 1)] });
        const { recording, lines } = recordingLogger();
        const result = await previewSwap(
            555,
            'old',
            'tok',
            { strategy, logger: recording, settings: chosenSettings({ chosen: ['swapped-before'], only: true }) },
            { enforceChosenOnly: true, excludeSwapped: true },
        );
        expect(result).toEqual({ ok: false, outcome: 'no-alternative' });
        expect(lines).toHaveLength(1);
        expect(strategy.getEligiblePhotos).not.toHaveBeenCalled();
        expect(strategy.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });

    test('without enforceChosenOnly the same settings still give a suggestion', async () => {
        const strategy = stubStrategy({ library: library() });
        const result = await previewSwap(555, 'old', 'tok', {
            strategy,
            logger,
            settings: chosenSettings({ chosen: ['entered'], only: true }),
        });
        expect(result).toEqual({ ok: true, outcome: 'ok', candidate: { id: 'fresh', member_id: 'mem1' } });
    });

    test('enforceChosenOnly with Submit Only off does not hold a suggestion back', async () => {
        const strategy = stubStrategy({ library: library() });
        const result = await previewSwap(
            555,
            'old',
            'tok',
            { strategy, logger, settings: chosenSettings({ chosen: ['entered'] }) },
            { enforceChosenOnly: true },
        );
        expect(result).toEqual({ ok: true, outcome: 'ok', candidate: { id: 'fresh', member_id: 'mem1' } });
    });

    test('enforceChosenOnly takes the chosen photo that is left', async () => {
        const strategy = stubStrategy({ library: [...library(), photo('mine', 1)] });
        const result = await previewSwap(
            555,
            'old',
            'tok',
            { strategy, logger, settings: chosenSettings({ chosen: ['mine'], only: true }) },
            { enforceChosenOnly: true },
        );
        expect(result).toEqual({ ok: true, outcome: 'ok', candidate: { id: 'mine', member_id: 'mem1' } });
    });

    test('with a chosenId nothing is ranked, enforcement or not', async () => {
        const strategy = stubStrategy({ library: library() });
        const result = await previewSwap(
            555,
            'old',
            'tok',
            { strategy, logger, settings: chosenSettings({ chosen: ['entered'], only: true }) },
            { chosenId: 'picked', enforceChosenOnly: true },
        );
        expect(result).toEqual({ ok: true, outcome: 'ok', candidate: { id: 'picked', member_id: 'mem1' } });
        expect(strategy.getEligiblePhotos).not.toHaveBeenCalled();
        expect(strategy.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });
});

describe('previewSwap with a chosen photo', () => {
    const chosen = (strategy: ReturnType<typeof stubStrategy>, chosenId: string, imageId = 'old') =>
        previewSwap(555, imageId, 'tok', { strategy, logger, settings: noSettings }, { chosenId });

    test('names the chosen photo as the candidate without ranking anything', async () => {
        const strategy = stubStrategy({ library: [photo('fresh', 1)] });
        expect(await chosen(strategy, 'picked')).toEqual({
            ok: true,
            outcome: 'ok',
            candidate: { id: 'picked', member_id: 'mem1' },
        });
        expect(strategy.getEligiblePhotos).not.toHaveBeenCalled();
        expect(strategy.getImageData).not.toHaveBeenCalled();
    });

    test('a photo swapped out earlier can be chosen', async () => {
        const strategy = stubStrategy();
        expect((await chosen(strategy, 'swapped-before')).ok).toBe(true);
    });

    test('the photo being replaced is refused as already entered', async () => {
        const strategy = stubStrategy();
        expect(await chosen(strategy, 'old')).toEqual({ ok: false, outcome: 'already-entered' });
    });

    test('another entered photo is refused as already entered', async () => {
        const strategy = stubStrategy();
        expect(await chosen(strategy, 'entered')).toEqual({ ok: false, outcome: 'already-entered' });
    });

    test('a live block still applies: nothing is named', async () => {
        const strategy = stubStrategy({ challenge: makeChallenge({ swap_locked: true }) });
        expect(await chosen(strategy, 'picked')).toEqual({ ok: false, outcome: 'not-available' });
    });

    test('the replaced entry must still be entered', async () => {
        const strategy = stubStrategy();
        expect(await chosen(strategy, 'picked', 'gone')).toEqual({ ok: false, outcome: 'not-available' });
    });

    test('an entry without a member id gives an empty one, not "undefined"', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries = [{ id: 'old' }];
        const strategy = stubStrategy({ challenge });
        expect((await chosen(strategy, 'picked')).ok).toBe(true);
        expect(await chosen(strategy, 'picked')).toMatchObject({ candidate: { id: 'picked', member_id: '' } });
    });
});

describe('swapEntry', () => {
    test('swaps the entry for the new photo', async () => {
        const strategy = stubStrategy();
        expect(await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger })).toEqual({ ok: true, outcome: 'ok' });
        expect(strategy.swapPhoto).toHaveBeenCalledWith(555, 'old', 'fresh', 'tok');
    });

    test('without a guard a guru-picked live entry is swapped out anyway (manual swaps pass none)', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries![1].guru_pick = true; // 'old' is guru-picked
        const strategy = stubStrategy({ challenge });
        expect(await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger })).toEqual({
            ok: true,
            outcome: 'ok',
        });
        expect(strategy.swapPhoto).toHaveBeenCalledWith(555, 'old', 'fresh', 'tok');
    });

    test('a guard refusing the live entry spends nothing', async () => {
        const strategy = stubStrategy();
        const guard = jest.fn((entry: { id?: unknown } | undefined) => entry?.id !== 'old');
        expect(await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, guard })).toEqual({
            ok: false,
            outcome: 'not-available',
        });
        expect(guard).toHaveBeenCalledWith(expect.objectContaining({ id: 'old' }));
        expect(strategy.swapPhoto).not.toHaveBeenCalled();
    });

    test('a guard that allows the live entry lets the swap through', async () => {
        const strategy = stubStrategy();
        expect(await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, guard: () => true })).toEqual({
            ok: true,
            outcome: 'ok',
        });
        expect(strategy.swapPhoto).toHaveBeenCalledWith(555, 'old', 'fresh', 'tok');
    });

    test('drops the photo chooser’s cached listing of the challenge', async () => {
        const cache =
            require('../../src/ts/core/services/libraryCache') as typeof import('../../src/ts/core/services/libraryCache');
        const listing = () => ({
            photos: [],
            memberId: null,
            wonIds: [],
            wonCount: 0,
            truncated: false,
            nextStart: 0,
            allowedKnown: true,
            readAtMs: Date.now(),
        });
        cache.writeListing(555, listing());
        cache.writeListing(556, listing());
        await swapEntry(555, 'old', 'fresh', 'tok', { strategy: stubStrategy(), logger });
        expect(cache.readFresh(555)).toBeNull();
        expect(cache.readFresh(556)).not.toBeNull();
        cache.clearLibraryCache();
    });

    test.each(['old', 'entered'])('refuses %s as the replacement', async (newId) => {
        const strategy = stubStrategy();
        expect((await swapEntry(555, 'old', newId, 'tok', { strategy, logger })).outcome).toBe('already-entered');
        expect(strategy.swapPhoto).not.toHaveBeenCalled();
    });

    test('a replacement with the same id as the replaced entry is already entered, nothing spent', async () => {
        const strategy = stubStrategy({
            challenge: makeChallenge({
                member: {
                    boost: { state: 'LOCKED', timeout: null },
                    ranking: { exposure: { exposure_factor: 50 }, entries: [{ id: 7, member_id: 'mem1' }], swaps: [] },
                },
            }),
        });
        expect(await swapEntry(555, '7', '7', 'tok', { strategy, logger })).toEqual({
            ok: false,
            outcome: 'already-entered',
        });
        expect(strategy.swapPhoto).not.toHaveBeenCalled();
    });

    test('a photo swapped out earlier can be swapped back in', async () => {
        const strategy = stubStrategy();
        expect(await swapEntry(555, 'old', 'swapped-before', 'tok', { strategy, logger })).toEqual({
            ok: true,
            outcome: 'ok',
        });
        expect(strategy.swapPhoto).toHaveBeenCalledWith(555, 'old', 'swapped-before', 'tok');
    });

    test('photo no longer entered → not-available', async () => {
        const strategy = stubStrategy();
        expect((await swapEntry(555, 'gone', 'fresh', 'tok', { strategy, logger })).outcome).toBe('not-available');
    });

    describe('with a limit on the swaps (autoSwapMax), held on the live challenge', () => {
        test('a live swap history that already holds that many spends nothing', async () => {
            // The pass counted none; the challenge read now holds one.
            const strategy = stubStrategy();
            expect(await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, maxSwaps: 1 })).toEqual({
                ok: false,
                outcome: 'not-available',
            });
            expect(strategy.swapPhoto).not.toHaveBeenCalled();
        });

        test('one below the limit swaps', async () => {
            const strategy = stubStrategy();
            expect(await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, maxSwaps: 2 })).toEqual({
                ok: true,
                outcome: 'ok',
            });
            expect(strategy.swapPhoto).toHaveBeenCalledTimes(1);
        });

        test('a challenge without a swap history has made none', async () => {
            const challenge = makeChallenge();
            delete challenge.member.ranking.swaps;
            const strategy = stubStrategy({ challenge });
            expect((await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, maxSwaps: 1 })).ok).toBe(true);
        });
    });
});

describe('swap back', () => {
    const { createMemoryLedger } = require('../../src/ts/core/swapBackStore') as typeof swapBackStoreModule;
    const { swapBack } = require('../../src/ts/core/services/currencyActions') as typeof currencyActionsModule;

    // Slot now holds 'repl'; the boosted original 'orig' sits in the swap history.
    const swappedChallenge = () =>
        makeChallenge({
            member: {
                boost: { state: 'USED', timeout: null },
                ranking: {
                    exposure: { exposure_factor: 50 },
                    entries: [{ id: 'repl', member_id: 'mem1' }],
                    swaps: [{ id: 'orig' }],
                },
            },
        });

    test('swapEntry records a swapped-out boosted photo in the ledger', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries![1].boosted = true; // 'old' is boosted
        const strategy = stubStrategy({ challenge });
        const ledger = createMemoryLedger();
        await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, ledger });
        expect(ledger.list(555)).toEqual([
            expect.objectContaining({ currentId: 'fresh', previousId: 'old', kind: 'boost' }),
        ]);
    });

    test('a rejected swap leaves the ledger alone', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries![1].boosted = true;
        const strategy = stubStrategy({
            challenge,
            overrides: { swapPhoto: jest.fn().mockResolvedValue({ ok: false, raw: null }) },
        });
        const ledger = createMemoryLedger();
        await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, ledger });
        expect(ledger.list(555)).toEqual([]);
    });

    test('swaps the recorded original back and clears the record', async () => {
        const strategy = stubStrategy({ challenge: swappedChallenge() });
        const ledger = createMemoryLedger();
        ledger.onSwapped(555, { id: 'orig', member_id: 'mem1', boosted: true }, 'repl');
        expect(await swapBack(555, 'repl', 'tok', { strategy, logger, ledger })).toEqual({ ok: true, outcome: 'ok' });
        expect(strategy.swapPhoto).toHaveBeenCalledWith(555, 'repl', 'orig', 'tok');
        expect(ledger.list(555)).toEqual([]);
    });

    test('a swap back drops the photo chooser’s cached listing of the challenge too', async () => {
        const cache =
            require('../../src/ts/core/services/libraryCache') as typeof import('../../src/ts/core/services/libraryCache');
        const strategy = stubStrategy({ challenge: swappedChallenge() });
        const ledger = createMemoryLedger();
        ledger.onSwapped(555, { id: 'orig', member_id: 'mem1', boosted: true }, 'repl');
        cache.writeListing(555, {
            photos: [],
            memberId: null,
            wonIds: [],
            wonCount: 0,
            truncated: false,
            nextStart: 0,
            allowedKnown: true,
            readAtMs: Date.now(),
        });
        await swapBack(555, 'repl', 'tok', { strategy, logger, ledger });
        expect(cache.readFresh(555)).toBeNull();
        cache.clearLibraryCache();
    });

    test('no record for that slot → not-available, nothing spent', async () => {
        const strategy = stubStrategy({ challenge: swappedChallenge() });
        expect((await swapBack(555, 'repl', 'tok', { strategy, logger, ledger: createMemoryLedger() })).outcome).toBe(
            'not-available',
        );
        expect(strategy.swapPhoto).not.toHaveBeenCalled();
    });

    test('a record the live challenge no longer matches is dropped, nothing spent', async () => {
        const live = swappedChallenge();
        live.member.ranking.swaps = []; // the original is not in the swap history
        const strategy = stubStrategy({ challenge: live });
        const ledger = createMemoryLedger();
        ledger.onSwapped(555, { id: 'orig', member_id: 'mem1', boosted: true }, 'repl');
        expect((await swapBack(555, 'repl', 'tok', { strategy, logger, ledger })).outcome).toBe('not-available');
        expect(strategy.swapPhoto).not.toHaveBeenCalled();
        expect(ledger.list(555)).toEqual([]);
    });

    test('out of swaps → no-balance, record kept', async () => {
        const strategy = stubStrategy({ challenge: swappedChallenge(), bankroll: { ...FULL, swaps: 0 } });
        const ledger = createMemoryLedger();
        ledger.onSwapped(555, { id: 'orig', member_id: 'mem1', boosted: true }, 'repl');
        expect((await swapBack(555, 'repl', 'tok', { strategy, logger, ledger })).outcome).toBe('no-balance');
        expect(ledger.list(555)).toHaveLength(1);
    });
});

describe('edge paths', () => {
    const { createMemoryLedger } = require('../../src/ts/core/swapBackStore') as typeof swapBackStoreModule;
    const { swapBack } = require('../../src/ts/core/services/currencyActions') as typeof currencyActionsModule;

    test('previewSwap: a live block (swap locked) spends and ranks nothing', async () => {
        const strategy = stubStrategy({ challenge: makeChallenge({ swap_locked: true }) });
        expect(await previewSwap(555, 'old', 'tok', { strategy, logger, settings: noSettings })).toEqual({
            ok: false,
            outcome: 'not-available',
        });
        expect(strategy.getEligiblePhotos).not.toHaveBeenCalled();
    });

    test('previewSwap: a library fetch failure → api-failed', async () => {
        const strategy = stubStrategy({
            overrides: { getEligiblePhotos: jest.fn().mockRejectedValue(new Error('503')) },
        });
        expect(await previewSwap(555, 'old', 'tok', { strategy, logger, settings: noSettings })).toEqual({
            ok: false,
            outcome: 'api-failed',
        });
    });

    test('previewSwap: tag settings are read per challenge when a settings facade is given', async () => {
        const settings = {
            getEffectiveTagSetting: jest.fn(() => undefined),
            getEffectiveSetting: jest.fn(() => true),
        };
        const strategy = stubStrategy({ library: [photo('fresh', 1)] });
        const result: { ok: boolean; candidate?: unknown } = await previewSwap(555, 'old', 'tok', {
            strategy,
            logger,
            settings: invalid(settings),
        });
        expect(result.ok).toBe(true);
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith(
            'mustIncludeTags',
            expect.objectContaining({ id: 555 }),
        );
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith(
            'shouldIncludeTags',
            expect.objectContaining({ id: 555 }),
        );
        expect(settings.getEffectiveSetting).toHaveBeenCalledWith('submitWithoutTagMatch', '555');
    });

    test('previewSwap: no member id anywhere → empty member_id, not "undefined"', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries = [{ id: 'old' }];
        const row = { ...photo('fresh', 1) };
        delete (row as { member_id?: string }).member_id;
        const strategy = stubStrategy({ challenge, library: [row] });
        const result: { ok: boolean; candidate?: unknown } = await previewSwap(555, 'old', 'tok', {
            strategy,
            logger,
            settings: noSettings,
        });
        expect(result.candidate).toEqual({ id: 'fresh', member_id: '' });
    });

    test('swapEntry: a live block (no swaps left) spends nothing', async () => {
        const strategy = stubStrategy({ bankroll: { ...FULL, swaps: 0 } });
        expect((await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger })).outcome).toBe('no-balance');
        expect(strategy.swapPhoto).not.toHaveBeenCalled();
    });

    test('swapEntry: a challenge without an entries list has nothing to swap', async () => {
        const challenge = makeChallenge();
        delete challenge.member.ranking.entries;
        const strategy = stubStrategy({ challenge });
        expect((await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger })).outcome).toBe('not-available');
    });

    test('swapBack: a live challenge with no swap history drops the record', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries = [{ id: 'repl', member_id: 'mem1' }];
        delete challenge.member.ranking.swaps;
        const strategy = stubStrategy({ challenge });
        const ledger = createMemoryLedger();
        ledger.onSwapped(555, { id: 'orig', member_id: 'mem1', boosted: true }, 'repl');
        expect((await swapBack(555, 'repl', 'tok', { strategy, logger, ledger })).outcome).toBe('not-available');
        expect(ledger.list(555)).toEqual([]);
    });

    test('swapBack: a server rejection keeps the record for a retry', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries = [{ id: 'repl', member_id: 'mem1' }];
        challenge.member.ranking.swaps = [{ id: 'orig' }];
        const strategy = stubStrategy({
            challenge,
            overrides: { swapPhoto: jest.fn().mockResolvedValue({ ok: false, raw: null }) },
        });
        const ledger = createMemoryLedger();
        ledger.onSwapped(555, { id: 'orig', member_id: 'mem1', boosted: true }, 'repl');
        expect((await swapBack(555, 'repl', 'tok', { strategy, logger, ledger })).outcome).toBe('api-failed');
        expect(ledger.list(555)).toHaveLength(1);
    });

    test('fillExposure: no member id from the profile or any entry → api-failed, nothing spent', async () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries = [];
        const strategy = stubStrategy({
            challenge,
            overrides: { getCurrentMemberProfile: jest.fn().mockResolvedValue(null) },
        });
        expect(await fillExposure(555, 'tok', { strategy, logger })).toEqual({ ok: false, outcome: 'api-failed' });
        expect(strategy.exposureAutofill).not.toHaveBeenCalled();
    });
});

describe('a spend that got no answer is not "rejected"', () => {
    const { createMemoryLedger } = require('../../src/ts/core/swapBackStore') as typeof swapBackStoreModule;
    const { swapBack } = require('../../src/ts/core/services/currencyActions') as typeof currencyActionsModule;
    const noAnswer = { ok: false, raw: null, unclear: true };
    // A spend that answers with the given result, and the live challenge list as the strategy reads it.
    const answering = (result: ActionResult) => jest.fn<Promise<ActionResult>, unknown[]>().mockResolvedValue(result);
    const listOf = () => jest.fn<Promise<{ challenges: FixtureChallenge[] }>, unknown[]>();

    test('a key and a fill say "unclear": they may have gone through, which a rejection would deny', async () => {
        const key = stubStrategy({ overrides: { keyUnlock: answering(noAnswer) } });
        expect(await unlockBoostWithKey(555, 'tok', { strategy: key, logger })).toEqual({
            ok: false,
            outcome: 'unclear',
        });
        const fill = stubStrategy({ overrides: { exposureAutofill: answering(noAnswer) } });
        expect(await fillExposure(555, 'tok', { strategy: fill, logger })).toEqual({ ok: false, outcome: 'unclear' });
    });

    // The live challenge before the swap, then after it: 'old' replaced by 'fresh'.
    const afterSwap = () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries = [
            { id: 'entered', member_id: 'mem1' },
            { id: 'fresh', member_id: 'mem1' },
        ];
        challenge.member.ranking.swaps = [{ id: 'swapped-before' }, { id: 'old' }];
        return challenge;
    };
    const boostedOld = () => {
        const challenge = makeChallenge();
        challenge.member.ranking.entries![1].boosted = true;
        return challenge;
    };
    const unclearSwap = (live: Array<FixtureChallenge | Error>) => {
        const strategy = stubStrategy({
            challenge: boostedOld(),
            overrides: { swapPhoto: answering(noAnswer) },
        });
        // The first read is the live re-check before the spend; the next ones settle the unanswered request.
        const reads = listOf().mockResolvedValueOnce({ challenges: [boostedOld()] });
        for (const next of live) {
            if (next instanceof Error) reads.mockRejectedValueOnce(next);
            else reads.mockResolvedValueOnce({ challenges: [next] });
        }
        strategy.getActiveChallenges = reads;
        return strategy;
    };

    test('a swap that did land is recorded as one, so its boosted photo can be swapped back', async () => {
        const strategy = unclearSwap([afterSwap()]);
        const ledger = createMemoryLedger();
        expect(await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, ledger })).toEqual({
            ok: true,
            outcome: 'ok',
        });
        expect(ledger.list(555)).toEqual([
            expect.objectContaining({ currentId: 'fresh', previousId: 'old', kind: 'boost' }),
        ]);
    });

    test('a swap that did not land stays unclear, and nothing is recorded', async () => {
        const strategy = unclearSwap([boostedOld()]);
        const ledger = createMemoryLedger();
        expect((await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, ledger })).outcome).toBe('unclear');
        expect(ledger.list(555)).toEqual([]);
    });

    test('a challenge that cannot be read to settle it, or that has left the list, stays unclear', async () => {
        for (const live of [[new Error('down')], [new Error('')], []]) {
            const strategy = unclearSwap(live);
            const ledger = createMemoryLedger();
            expect((await swapEntry(555, 'old', 'fresh', 'tok', { strategy, logger, ledger })).outcome).toBe('unclear');
            expect(ledger.list(555)).toEqual([]);
        }
    });

    test('a swap-back that did land drops its record; one that did not keeps it', async () => {
        const entered = (id: string) => {
            const challenge = makeChallenge();
            challenge.member.ranking.entries = [{ id, member_id: 'mem1' }];
            challenge.member.ranking.swaps = [{ id: id === 'repl' ? 'orig' : 'repl' }];
            return challenge;
        };
        for (const [after, landed] of [
            [entered('orig'), true],
            [entered('repl'), false],
        ] as const) {
            const strategy = stubStrategy({
                challenge: entered('repl'),
                overrides: { swapPhoto: answering(noAnswer) },
            });
            strategy.getActiveChallenges = listOf()
                .mockResolvedValueOnce({ challenges: [entered('repl')] })
                .mockResolvedValueOnce({ challenges: [after] });
            const ledger = createMemoryLedger();
            ledger.onSwapped(555, { id: 'orig', member_id: 'mem1', boosted: true }, 'repl');
            const result = await swapBack(555, 'repl', 'tok', { strategy, logger, ledger });
            expect(result.outcome).toBe(landed ? 'ok' : 'unclear');
            expect(ledger.list(555)).toHaveLength(landed ? 0 : 1);
        }
    });
});
