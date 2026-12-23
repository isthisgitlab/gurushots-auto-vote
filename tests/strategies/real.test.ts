/**
 * Unit tests for the real-strategy binder in src/ts/core/strategies/real/index.ts:
 *   - runTurboGame: the classic pair-by-pair Turbo mini-game loop (first pick, flip
 *     on a wrong pick, early stop on WON, skip of resolved / malformed battles)
 *     and the dispatch by turbo mode (classic / Snap / unknown);
 *   - joinChallenge: the manual single-join wrapper (spendCoins must be `true`
 *     exactly — anything truthy-but-not-true must not spend coins);
 *   - fetchChallengesAndVote: the join and claim pre-step gating and the deps it hands to
 *     the shared runVotingPass (real mode keeps the real cleanupStaleMetadata);
 *   - applyBoostsOnSuspend: the sleep-boost binder over the persisted entry-age ledger.
 *
 * Every collaborator is mocked; sleep resolves immediately so no real timer runs.
 */

jest.mock('../../src/ts/core/strategies/real/activeChallenges', () => ({ getActiveChallenges: jest.fn() }));
jest.mock('../../src/ts/core/api/voting', () => ({ getVoteImages: jest.fn(), submitVotes: jest.fn() }));
jest.mock('../../src/ts/core/strategies/real/applyBoost', () => ({ applyBoost: jest.fn() }));
jest.mock('../../src/ts/core/strategies/real/snapGame', () => ({ runSnapGame: jest.fn() }));
jest.mock('../../src/ts/core/api/boost', () => ({ applyBoostToEntry: jest.fn() }));
jest.mock('../../src/ts/core/api/turbo', () => ({
    getChallengeTurbo: jest.fn(),
    submitTurboSelection: jest.fn(),
    applyTurbo: jest.fn(),
    TURBO_SELECTION_DELAY_MS: 1234,
}));
jest.mock('../../src/ts/core/api/submissions', () => ({
    getEligiblePhotos: jest.fn(),
    getEligiblePhotosWalk: jest.fn(),
    getImageData: jest.fn(),
    submitToChallenge: jest.fn(),
}));
jest.mock('../../src/ts/core/api/currency', () => ({
    keyUnlock: jest.fn(),
    swapPhoto: jest.fn(),
    exposureAutofill: jest.fn(),
}));
jest.mock('../../src/ts/core/api/tags', () => ({
    getCurrentMemberProfile: jest.fn(),
    searchTagAutocomplete: jest.fn(),
}));
jest.mock('../../src/ts/core/api/join', () => ({
    getMemberChallenges: jest.fn(),
    getBankroll: jest.fn(),
    coinsUnlock: jest.fn(),
}));
jest.mock('../../src/ts/core/metadata', () => ({ cleanupStaleMetadata: jest.fn(() => true) }));
jest.mock('../../src/ts/core/timing', () => ({
    sleep: jest.fn(() => Promise.resolve()),
    getRandomDelay: jest.fn(() => 3210),
}));
jest.mock('../../src/ts/core/services/votingOrchestrator', () => ({ runVotingPass: jest.fn() }));
jest.mock('../../src/ts/core/services/votingOrchestrator/suspendBoostRunner', () => ({
    runSuspendBoosts: jest.fn(async () => []),
}));
jest.mock('../../src/ts/core/services/newEntryTracker', () => ({
    createMetadataEntryTracker: jest.fn(() => ({ kind: 'metadata-tracker' })),
}));
jest.mock('../../src/ts/core/services/joinChallenges', () => ({
    runJoinPass: jest.fn(),
    joinChallengeSingle: jest.fn(),
    forgetUnconfirmedPayment: jest.fn(),
}));
// The real module's exports are non-configurable getters, so the CLAIM_ENDPOINTS name list the strategy projects
// from rides along instead of the factory replacing the module whole.
jest.mock('../../src/ts/core/services/autoClaim', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/services/autoClaim')>(
        '../../src/ts/core/services/autoClaim',
    ),
    runClaimPass: jest.fn(),
}));
jest.mock('../../src/ts/core/services/scenarioRunner/installation', () => ({
    publishInstallationOverlay: jest.fn(async () => 'none'),
    runInstallationStage: jest.fn(async () => 'none'),
}));
jest.mock('../../src/ts/core/services/missions', () => ({
    loadMissionNeeds: jest.fn(async () => null),
    registerMissionNeeds: jest.fn((_token: string, needs: missionsModule.MissionNeeds | null) =>
        needs ? jest.fn() : null,
    ),
}));
jest.mock('../../src/ts/core/api/rewards', () => ({
    getMyCompletedChallenges: jest.fn(),
    claimChallengeResources: jest.fn(),
    getMyMissions: jest.fn(),
    claimMissionPrize: jest.fn(),
}));
jest.mock('../../src/ts/core/joinStateStore', () => ({
    joinStateStore: { kind: 'join-state-store' },
    acquireUnlockLock: jest.fn(),
}));

import logger = require('../../src/ts/core/logger');
import turboModule = require('../../src/ts/core/api/turbo');
const turbo = jest.mocked(turboModule);
import timingModule = require('../../src/ts/core/timing');
const timing = jest.mocked(timingModule);
import metadataModule = require('../../src/ts/core/metadata');
const metadata = jest.mocked(metadataModule);
import joinModule = require('../../src/ts/core/api/join');
const join = jest.mocked(joinModule);
import currencyModule = require('../../src/ts/core/api/currency');
const currency = jest.mocked(currencyModule);
import tagsModule = require('../../src/ts/core/api/tags');
const tags = jest.mocked(tagsModule);
import submissionsModule = require('../../src/ts/core/api/submissions');
const submissions = jest.mocked(submissionsModule);
const { joinStateStore, acquireUnlockLock } = jest.mocked(
    require('../../src/ts/core/joinStateStore') as typeof joinStateStoreModule,
);
const { runVotingPass } = jest.mocked(
    require('../../src/ts/core/services/votingOrchestrator') as typeof votingOrchestratorModule,
);
const { runSuspendBoosts } = jest.mocked(
    require('../../src/ts/core/services/votingOrchestrator/suspendBoostRunner') as typeof boostModule,
);
const { runJoinPass, joinChallengeSingle, forgetUnconfirmedPayment } = jest.mocked(
    require('../../src/ts/core/services/joinChallenges') as typeof joinChallengesModule,
);
const { runClaimPass } = jest.mocked(require('../../src/ts/core/services/autoClaim') as typeof autoClaimModule);
const { loadMissionNeeds, registerMissionNeeds } = jest.mocked(
    require('../../src/ts/core/services/missions') as typeof missionsModule,
);
const { publishInstallationOverlay, runInstallationStage } = jest.mocked(
    require('../../src/ts/core/services/scenarioRunner/installation') as typeof installationModule,
);
import rewardsModule = require('../../src/ts/core/api/rewards');
const rewards = jest.mocked(rewardsModule);
import main = require('../../src/ts/core/strategies/real');
import { scenarioStateLedger, scenarioStepLock } from '../../src/ts/core/scenarioStateStore';
import entryAgeStoreModule = require('../../src/ts/core/entryAgeStore');
import type * as joinStateStoreModule from '../../src/ts/core/joinStateStore';
import type * as votingOrchestratorModule from '../../src/ts/core/services/votingOrchestrator';
import type * as boostModule from '../../src/ts/core/services/votingOrchestrator/suspendBoostRunner';
import type * as joinChallengesModule from '../../src/ts/core/services/joinChallenges';
import type * as autoClaimModule from '../../src/ts/core/services/autoClaim';
import type * as missionsModule from '../../src/ts/core/services/missions';
import type * as installationModule from '../../src/ts/core/services/scenarioRunner/installation';
import type * as snapGameModule from '../../src/ts/core/strategies/real/snapGame';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import type { CategoryLogger } from '../../src/ts/core/logger';
import { invalid } from '../helpers/invalid';
import { installHeadlessStore, removeHeadlessStore } from '../helpers/headlessStore';
import { installHeadlessTestPlatform } from '../helpers/platform';

const { runTurboGame, joinChallenge, fetchChallengesAndVote } = main;
const { runSnapGame } = jest.mocked(require('../../src/ts/core/strategies/real/snapGame') as typeof snapGameModule);

// A partial challenge: the mini-game reads only its id, title and turbo mode.
const CHALLENGE = invalid<Challenge>({ id: 42, title: 'Turbo Test', member: { turbo: { mode: 'classic' } } });
const SNAP_CHALLENGE = invalid<Challenge>({ id: 43, title: 'Snap Test', member: { turbo: { mode: 'snap' } } });

const scopedWarnings = () =>
    jest
        .mocked(logger.withCategory)
        .mock.results.flatMap((r) => jest.mocked(r.value as CategoryLogger).warning.mock.calls.map((call) => call[0]));

const battle = (overrides = {}) => ({ isSuccess: null, firstImageId: 'f1', secondImageId: 's1', ...overrides });

beforeEach(() => {
    jest.clearAllMocks();
});

describe('module wiring', () => {
    test('builds exactly one metadata-backed entry tracker at load time', () => {
        // clearAllMocks ran after module load, so re-load main in an isolated
        // registry (explicit jest.mock factories are shared with it).
        let isolatedFactory;
        jest.isolateModules(() => {
            isolatedFactory = (
                require('../../src/ts/core/services/newEntryTracker') as typeof import('../../src/ts/core/services/newEntryTracker')
            ).createMetadataEntryTracker;
            require('../../src/ts/core/strategies/real');
        });
        expect(isolatedFactory).toHaveBeenCalledTimes(1);
        expect(isolatedFactory).toHaveBeenCalledWith();
    });

    test('exposes the entry-picking boost and the title-pinned challenge read', () => {
        expect(main.applyBoost).toBe(
            (
                require('../../src/ts/core/strategies/real/applyBoost') as typeof import('../../src/ts/core/strategies/real/applyBoost')
            ).applyBoost,
        );
        expect(main.getActiveChallenges).toBe(
            (
                require('../../src/ts/core/strategies/real/activeChallenges') as typeof import('../../src/ts/core/strategies/real/activeChallenges')
            ).getActiveChallenges,
        );
    });
});

describe('applyBoostsOnSuspend', () => {
    test('binds the challenges, token and instant it is given, over the persisted entry-age ledger', async () => {
        const challenges = [invalid<Challenge>({ id: 1 })];

        await main.applyBoostsOnSuspend(challenges, 'tok', 1_700_000_000);

        const [passed, token, deps, now] = runSuspendBoosts.mock.calls[0];
        expect(passed).toBe(challenges);
        expect(token).toBe('tok');
        expect(now).toBe(1_700_000_000);
        expect(deps.entryAges).toBe(entryAgeStoreModule.entryAgeLedger);
    });
});

describe('runTurboGame (classic)', () => {
    test('uses the injected Classic transport for a wrong pick and a winning flip', async () => {
        const classicTransport = {
            getChallengeTurbo: jest
                .fn<ReturnType<typeof turbo.getChallengeTurbo>, Parameters<typeof turbo.getChallengeTurbo>>()
                .mockResolvedValue({ battles: [battle()] }),
            submitTurboSelection: jest
                .fn<ReturnType<typeof turbo.submitTurboSelection>, Parameters<typeof turbo.submitTurboSelection>>()
                .mockResolvedValueOnce(invalid({ ok: false, state: 'IN_PROGRESS' }))
                .mockResolvedValueOnce(invalid({ ok: true, state: 'WON' })),
        };
        const result = await runTurboGame(CHALLENGE, 'tok', { classicTransport });
        expect(result).toMatchObject({ kind: 'classic', played: 1, correct: 1, flipped: 1, won: true });
        expect(classicTransport.submitTurboSelection.mock.calls).toEqual([
            [42, 'f1', 'tok'],
            [42, 's1', 'tok'],
        ]);
        expect(turbo.getChallengeTurbo).not.toHaveBeenCalled();
        expect(turbo.submitTurboSelection).not.toHaveBeenCalled();
    });

    test('stops when the injected Classic transport cannot confirm a selection', async () => {
        const classicTransport = {
            getChallengeTurbo: jest
                .fn<ReturnType<typeof turbo.getChallengeTurbo>, Parameters<typeof turbo.getChallengeTurbo>>()
                .mockResolvedValue({ battles: [battle()] }),
            submitTurboSelection: jest
                .fn<ReturnType<typeof turbo.submitTurboSelection>, Parameters<typeof turbo.submitTurboSelection>>()
                .mockRejectedValue(new Error('Action unavailable')),
        };
        await expect(runTurboGame(CHALLENGE, 'tok', { classicTransport })).rejects.toThrow('Action unavailable');
        expect(classicTransport.submitTurboSelection).toHaveBeenCalledTimes(1);
    });
    test('returns an all-zero summary and warns when no battle set is returned', async () => {
        turbo.getChallengeTurbo.mockResolvedValue(null);

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toEqual({ kind: 'classic', played: 0, correct: 0, flipped: 0, doubleFailed: 0, won: false });
        expect(turbo.getChallengeTurbo).toHaveBeenCalledWith(42, 'tok');
        expect(turbo.submitTurboSelection).not.toHaveBeenCalled();
        expect(scopedWarnings()).toEqual([expect.stringContaining('No turbo battle set returned')]);
    });

    test('skips already-resolved battles and counts malformed pairs as double-failed', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({
            battles: [
                battle({ isSuccess: true }),
                battle({ isSuccess: false }),
                battle({ firstImageId: null }),
                battle({ secondImageId: '' }),
            ],
        });

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toEqual({ kind: 'classic', played: 0, correct: 0, flipped: 0, doubleFailed: 2, won: false });
        expect(turbo.submitTurboSelection).not.toHaveBeenCalled();
        expect(timing.sleep).not.toHaveBeenCalled();
    });

    test('a correct first pick counts as correct and paces with the selection delay', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({
            battles: [battle({ firstImageId: 'a1', secondImageId: 'a2' }), battle({ firstImageId: 'b1' })],
        });
        turbo.submitTurboSelection.mockResolvedValue(invalid({ ok: true, state: 'PLAYING' }));

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toEqual({ kind: 'classic', played: 2, correct: 2, flipped: 0, doubleFailed: 0, won: false });
        expect(turbo.submitTurboSelection.mock.calls).toEqual([
            [42, 'a1', 'tok'],
            [42, 'b1', 'tok'],
        ]);
        expect(timing.sleep).toHaveBeenCalledTimes(2);
        expect(timing.sleep).toHaveBeenCalledWith(1234);
    });

    test('stops immediately once a first pick reports WON', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({ battles: [battle(), battle({ firstImageId: 'never' })] });
        turbo.submitTurboSelection.mockResolvedValue(invalid({ ok: true, state: 'WON' }));

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toEqual({ kind: 'classic', played: 1, correct: 1, flipped: 0, doubleFailed: 0, won: true });
        expect(turbo.submitTurboSelection).toHaveBeenCalledTimes(1);
        expect(timing.sleep).not.toHaveBeenCalled();
    });

    test('flips to the second image after a wrong first pick', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({ battles: [battle({ firstImageId: 'x1', secondImageId: 'x2' })] });
        turbo.submitTurboSelection
            .mockResolvedValueOnce(invalid({ ok: false }))
            .mockResolvedValueOnce(invalid({ ok: true, state: 'PLAYING' }));

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toEqual({ kind: 'classic', played: 1, correct: 1, flipped: 1, doubleFailed: 0, won: false });
        expect(turbo.submitTurboSelection.mock.calls).toEqual([
            [42, 'x1', 'tok'],
            [42, 'x2', 'tok'],
        ]);
        // One pause before the flip, one after the battle.
        expect(timing.sleep).toHaveBeenCalledTimes(2);
    });

    test('a flipped pick that reports WON ends the game', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({ battles: [battle(), battle({ firstImageId: 'never' })] });
        turbo.submitTurboSelection
            .mockResolvedValueOnce(invalid({ ok: false }))
            .mockResolvedValueOnce(invalid({ ok: true, state: 'WON' }));

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toEqual({ kind: 'classic', played: 1, correct: 1, flipped: 1, doubleFailed: 0, won: true });
        expect(turbo.submitTurboSelection).toHaveBeenCalledTimes(2);
        expect(timing.sleep).toHaveBeenCalledTimes(1);
    });

    test('both picks failing counts double-failed and logs the second error code', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({ battles: [battle()] });
        turbo.submitTurboSelection
            .mockResolvedValueOnce(invalid({ ok: false, errorCode: 'FIRST' }))
            .mockResolvedValueOnce(invalid({ ok: false, errorCode: 'SECOND' }));

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toEqual({ kind: 'classic', played: 1, correct: 0, flipped: 0, doubleFailed: 1, won: false });
        expect(scopedWarnings()).toEqual([expect.stringContaining('error_code=SECOND')]);
    });

    test('falls back to the first pick error code when the second has none', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({ battles: [battle()] });
        turbo.submitTurboSelection
            .mockResolvedValueOnce(invalid({ ok: false, errorCode: 'FIRST' }))
            .mockResolvedValueOnce(invalid({ ok: false }));

        await runTurboGame(CHALLENGE, 'tok');

        expect(scopedWarnings()).toEqual([expect.stringContaining('error_code=FIRST')]);
    });

    test('a double failure with no error code at all is counted but not logged', async () => {
        turbo.getChallengeTurbo.mockResolvedValue({ battles: [battle()] });
        turbo.submitTurboSelection.mockResolvedValue(invalid({ ok: false }));

        const result = await runTurboGame(CHALLENGE, 'tok');

        expect(result).toMatchObject({ doubleFailed: 1 });
        expect(scopedWarnings()).toEqual([]);
    });
});

describe('runTurboGame (dispatch)', () => {
    test('a Snap turbo goes to the Snap runner and never opens the classic game', async () => {
        const snap = {
            answered: 10,
            total: 10,
            meanAgreement: 70,
            won: true,
            stopReason: 'completed',
        } as const;
        runSnapGame.mockResolvedValue(snap);

        await expect(runTurboGame(SNAP_CHALLENGE, 'tok')).resolves.toEqual({ kind: 'snap', ...snap });

        expect(runSnapGame).toHaveBeenCalledWith(SNAP_CHALLENGE, 'tok', {});
        expect(turbo.getChallengeTurbo).not.toHaveBeenCalled();
    });

    test('hands the caller its options to the Snap runner', async () => {
        const options = { isCancelled: () => true };
        runSnapGame.mockResolvedValue({
            answered: 0,
            total: 0,
            meanAgreement: null,
            won: false,
            stopReason: 'cancelled',
        });

        await runTurboGame(SNAP_CHALLENGE, 'tok', options);

        expect(runSnapGame).toHaveBeenCalledWith(SNAP_CHALLENGE, 'tok', options);
    });

    test.each([[undefined], ['other']])('a turbo of mode %p is not played and is warned about', async (mode) => {
        const challenge = invalid<Challenge>({ id: 44, title: 'Mystery', member: { turbo: { mode } } });

        await expect(runTurboGame(challenge, 'tok')).resolves.toEqual({
            kind: 'classic',
            played: 0,
            correct: 0,
            flipped: 0,
            doubleFailed: 0,
            won: false,
        });

        expect(turbo.getChallengeTurbo).not.toHaveBeenCalled();
        expect(runSnapGame).not.toHaveBeenCalled();
        expect(scopedWarnings()).toEqual([expect.stringContaining('Turbo mode unknown')]);
    });
});

describe('submit and swap record when the photo went in', () => {
    const landed = { ok: true, raw: { success: true } };

    // The landed submit and swap run the real chosen-photos consumption
    // through the facade: it reads and writes settings, so these tests sit on
    // the planted store, never the developer's real config. Scoped here — the
    // headless seam also flips runtime.isHeadlessService(), which the rest of
    // the file's strategy wiring must not see.
    beforeEach(() => {
        installHeadlessStore();
    });
    afterEach(() => {
        removeHeadlessStore();
    });

    test('a submit that landed is recorded exactly, and the endpoint’s result is returned as it came', async () => {
        const mark = jest
            .spyOn(entryAgeStoreModule.entryAgeLedger, 'markSubmitted')
            .mockImplementation(() => undefined);
        submissions.submitToChallenge.mockResolvedValueOnce(landed);

        await expect(main.submitToChallenge(7, ['a', 'b'], 'tok')).resolves.toBe(landed);

        expect(submissions.submitToChallenge).toHaveBeenCalledWith(7, ['a', 'b'], 'tok');
        expect(mark).toHaveBeenCalledWith(7, ['a', 'b'], expect.any(Number));
        mark.mockRestore();
    });

    test('a swap that landed records the photo swapped in; one that failed records nothing', async () => {
        const mark = jest
            .spyOn(entryAgeStoreModule.entryAgeLedger, 'markSubmitted')
            .mockImplementation(() => undefined);
        currency.swapPhoto.mockResolvedValueOnce(landed);
        await main.swapPhoto(7, 'old', 'new', 'tok');
        expect(currency.swapPhoto).toHaveBeenCalledWith(7, 'old', 'new', 'tok');
        expect(mark).toHaveBeenCalledWith(7, ['new'], expect.any(Number));

        mark.mockClear();
        currency.swapPhoto.mockResolvedValueOnce({ ok: false, raw: null });
        await main.swapPhoto(7, 'old', 'new', 'tok');
        expect(mark).not.toHaveBeenCalled();
        mark.mockRestore();
    });

    test('the voting pass and the join submit through the recording ones', async () => {
        await fetchChallengesAndVote('tok');
        expect(runVotingPass.mock.calls[0][2].api.submitToChallenge).toBe(main.submitToChallenge);
        expect(runVotingPass.mock.calls[0][2].currency?.strategy.swapPhoto).toBe(main.swapPhoto);
    });
});

describe('joinChallenge', () => {
    test('passes the confirmed cost on, and only when there is one', async () => {
        joinChallengeSingle.mockResolvedValue(invalid({ status: 'needs-confirm' }));
        await joinChallenge(7, true, 'tok', 100);
        expect(joinChallengeSingle).toHaveBeenLastCalledWith(7, 'tok', expect.anything(), {
            spendCoins: true,
            expectedCost: 100,
        });
        await joinChallenge(7, true, 'tok');
        expect(joinChallengeSingle).toHaveBeenLastCalledWith(7, 'tok', expect.anything(), { spendCoins: true });
    });

    test('forwards to joinChallengeSingle with the shared join deps', async () => {
        joinChallengeSingle.mockResolvedValue(invalid({ status: 'joined' }));

        const result = await joinChallenge(7, true, 'tok');

        expect(result).toEqual({ status: 'joined' });
        expect(joinChallengeSingle).toHaveBeenCalledWith(
            7,
            'tok',
            expect.objectContaining({
                getMemberChallenges: join.getMemberChallenges,
                getBankroll: join.getBankroll,
                coinsUnlock: join.coinsUnlock,
                // the recording one (services/entryTimes), not the raw endpoint
                submitToChallenge: main.submitToChallenge,
                getEligiblePhotos: submissions.getEligiblePhotos,
                getEligiblePhotosWalk: submissions.getEligiblePhotosWalk,
                // the join pick's votes lookup
                getImageData: submissions.getImageData,
                getCurrentMemberProfile: tags.getCurrentMemberProfile,
                searchTagAutocomplete: tags.searchTagAutocomplete,
                joinStateStore,
                acquireUnlockLock,
            }),
            { spendCoins: true },
        );
    });

    test.each(invalid<boolean[]>([false, 'true', 1, undefined]))(
        'spendCoins=%p is never treated as consent to spend',
        async (flag) => {
            await joinChallenge('7', flag, 'tok');

            expect(joinChallengeSingle).toHaveBeenCalledWith('7', 'tok', expect.any(Object), { spendCoins: false });
        },
    );
});

describe('forgetUnconfirmedPayment', () => {
    test('forwards to the service with the shared join deps, so it sees the same claims a join writes', async () => {
        forgetUnconfirmedPayment.mockResolvedValue({ status: 'forgotten', challengeId: 7 });
        expect(await main.forgetUnconfirmedPayment(7, 'tok')).toEqual({ status: 'forgotten', challengeId: 7 });
        expect(forgetUnconfirmedPayment).toHaveBeenCalledWith(
            7,
            'tok',
            expect.objectContaining({ joinStateStore, acquireUnlockLock }),
        );
    });
});

describe('fetchChallengesAndVote', () => {
    beforeEach(() => {
        runVotingPass.mockResolvedValue({ success: true, challenges: [] });
        runJoinPass.mockResolvedValue(invalid(undefined));
        runClaimPass.mockResolvedValue(invalid(undefined));
    });

    test('runs the claim pre-step after join and before voting, with the rewards endpoints', async () => {
        const order: string[] = [];
        runJoinPass.mockImplementation(invalid(async () => order.push('join')));
        runClaimPass.mockImplementation(invalid(async () => order.push('claim')));
        runVotingPass.mockImplementation(async () => {
            order.push('vote');
            return { success: true };
        });

        await fetchChallengesAndVote('tok');

        expect(order).toEqual(['join', 'claim', 'vote']);
        expect(runClaimPass).toHaveBeenCalledWith('tok', expect.any(Number), {
            getMyCompletedChallenges: rewards.getMyCompletedChallenges,
            claimChallengeResources: rewards.claimChallengeResources,
            getMyMissions: rewards.getMyMissions,
            claimMissionPrize: rewards.claimMissionPrize,
            // the cycle's record of what a scenario action already claimed
            operations: expect.any(Object),
        });
    });

    test('skips the claim pre-step for a single-challenge run', async () => {
        await fetchChallengesAndVote('tok', 99);

        expect(runClaimPass).not.toHaveBeenCalled();
    });

    test.each([
        ['an Error', new Error('boom'), 'boom'],
        ['a non-Error value', 'plain failure', 'plain failure'],
    ])('a claim pass that throws %s is logged and voting still runs', async (_label, thrown, expected) => {
        runClaimPass.mockRejectedValue(thrown);

        const result = await fetchChallengesAndVote('tok');

        expect(result).toEqual({ success: true, challenges: [] });
        expect(runVotingPass).toHaveBeenCalledTimes(1);
        expect(scopedWarnings()).toEqual([`claim pass errored (voting continues): ${expected}`]);
    });

    test('runs the join pre-step before voting on a full pass', async () => {
        const order: string[] = [];
        runJoinPass.mockImplementation(invalid(async () => order.push('join')));
        runVotingPass.mockImplementation(async () => {
            order.push('vote');
            return { success: true };
        });

        const result = await fetchChallengesAndVote('tok');

        expect(result).toEqual({ success: true });
        expect(order).toEqual(['join', 'vote']);
        expect(runJoinPass).toHaveBeenCalledWith(
            'tok',
            expect.any(Number),
            expect.objectContaining({ joinStateStore }),
            null,
        );
    });

    test('the installation stage runs first: before the mission read, the pre-steps and the pass', async () => {
        runVotingPass.mockResolvedValue({ success: true });

        await fetchChallengesAndVote('tok');

        // the persisted ledger and the cross-process step lock: this is the real run, not the mock one; a full pass also
        // runs the installation's account rules
        expect(runInstallationStage).toHaveBeenCalledTimes(1);
        expect(runInstallationStage).toHaveBeenCalledWith(
            expect.objectContaining({
                token: 'tok',
                ledger: scenarioStateLedger,
                lock: scenarioStepLock,
                reads: {
                    getBankroll: join.getBankroll,
                    getMyMissions: rewards.getMyMissions,
                    getMyCompletedChallenges: rewards.getMyCompletedChallenges,
                },
                operations: expect.any(Object),
            }),
            { rules: true },
        );
        expect(publishInstallationOverlay).not.toHaveBeenCalled();
        const published = runInstallationStage.mock.invocationCallOrder[0]!;
        expect(published).toBeLessThan(loadMissionNeeds.mock.invocationCallOrder[0]!);
        expect(published).toBeLessThan(runJoinPass.mock.invocationCallOrder[0]!);
        expect(published).toBeLessThan(runVotingPass.mock.invocationCallOrder[0]!);
    });

    test("a single-challenge run only publishes: its reads need the owner's current settings, and it runs no account work", async () => {
        runVotingPass.mockResolvedValue({ success: true });
        await fetchChallengesAndVote('tok', 9);
        expect(publishInstallationOverlay).toHaveBeenCalledTimes(1);
        expect(runInstallationStage).not.toHaveBeenCalled();
    });

    test('reads the missions once and hands the same needs to the join pre-step and the pass', async () => {
        const needs = { join: 2, fill: 0, turbo: 1, boost: 0, vote: 0 };
        loadMissionNeeds.mockResolvedValueOnce(needs);
        const unregister = jest.fn();
        registerMissionNeeds.mockReturnValueOnce(unregister);
        runVotingPass.mockResolvedValue({ success: true });

        await fetchChallengesAndVote('tok');

        expect(loadMissionNeeds).toHaveBeenCalledTimes(1);
        expect(loadMissionNeeds).toHaveBeenCalledWith('tok', expect.any(Number), {
            getMyMissions: rewards.getMyMissions,
        });
        expect(runJoinPass.mock.calls[0][3]).toBe(needs);
        expect(runVotingPass.mock.calls[0][2].missions).toBe(needs);
        expect(runVotingPass.mock.calls[0][2].refreshMissionNeeds).toBeNull();
        expect(registerMissionNeeds).toHaveBeenCalledWith('tok', needs);
        expect(registerMissionNeeds.mock.invocationCallOrder[0]).toBeLessThan(runJoinPass.mock.invocationCallOrder[0]!);
        expect(unregister).toHaveBeenCalledTimes(1);
    });

    test('headless Android passes a live mission refresh to the voting pass', async () => {
        installHeadlessTestPlatform();
        loadMissionNeeds
            .mockResolvedValueOnce({ join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 })
            .mockResolvedValueOnce({ join: 0, fill: 0, turbo: 0, boost: 0, vote: 0 });
        await fetchChallengesAndVote('tok');
        const refresh = runVotingPass.mock.calls.at(-1)![2].refreshMissionNeeds;
        expect(refresh).toEqual(expect.any(Function));
        await expect(refresh?.()).resolves.toMatchObject({ turbo: 0 });
        expect(loadMissionNeeds).toHaveBeenLastCalledWith('tok', expect.any(Number), {
            getMyMissions: rewards.getMyMissions,
        });
    });

    test('skips the join pre-step for a single-challenge run', async () => {
        await fetchChallengesAndVote('tok', 99);

        expect(runJoinPass).not.toHaveBeenCalled();
        expect(runVotingPass).toHaveBeenCalledWith('tok', 99, expect.any(Object));
    });

    test.each([
        ['an Error', new Error('boom'), 'boom'],
        ['a non-Error value', 'plain failure', 'plain failure'],
    ])('a join pass that throws %s is logged and voting still runs', async (_label, thrown, expected) => {
        runJoinPass.mockRejectedValue(thrown);

        const result = await fetchChallengesAndVote('tok');

        expect(result).toEqual({ success: true, challenges: [] });
        expect(runVotingPass).toHaveBeenCalledTimes(1);
        expect(scopedWarnings()).toEqual([`join pass errored (voting continues): ${expected}`]);
    });

    test('hands runVotingPass the real api surface, real metadata cleanup and entry tracker', async () => {
        await fetchChallengesAndVote('tok');

        const [token, filter, deps] = runVotingPass.mock.calls[0];
        expect(token).toBe('tok');
        expect(filter).toBeNull();
        // Real mode must keep the real cleanup — only the mock binder passes null.
        expect(deps.cleanupStaleMetadata).toBe(metadata.cleanupStaleMetadata);
        expect(deps.entryTracker).toEqual({ kind: 'metadata-tracker' });
        expect(deps.api.runTurboGame).toBe(runTurboGame);
        expect(deps.api.getCurrentMemberProfile).toBe(tags.getCurrentMemberProfile);
        expect(deps.api.searchTagAutocomplete).toBe(tags.searchTagAutocomplete);
        expect(deps.api.getImageData).toBe(submissions.getImageData);
        expect(Object.keys(deps.api).sort()).toEqual(
            [
                'applyBoost',
                'applyBoostToEntry',
                'applyTurbo',
                'getActiveChallenges',
                'getCurrentMemberProfile',
                'getEligiblePhotos',
                'getEligiblePhotosWalk',
                'getImageData',
                'getMyCompletedChallenges',
                'getMyMissions',
                'getVoteImages',
                'runTurboGame',
                'searchTagAutocomplete',
                'submitToChallenge',
                'submitVotes',
            ].sort(),
        );
    });

    test('inter-challenge delay is a random 2-5s spacing', async () => {
        await fetchChallengesAndVote('tok');

        const { interChallengeDelay } = runVotingPass.mock.calls[0][2];
        expect(interChallengeDelay()).toBe(3210);
        expect(timing.getRandomDelay).toHaveBeenCalledWith(2000, 5000);
    });
});
