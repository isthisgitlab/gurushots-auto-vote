/**
 * votingOrchestrator — the single voting-pass loop both API strategies run.
 *
 * Covers the contracts the unfork must never regress:
 *   - deadline actions dispatch in orderDeadlineActions' order, sequentially
 *   - every cancellation checkpoint (per-challenge, between actions, before
 *     vote, before submit, after submit) aborts with the shared envelope
 *   - empty-list and challengeIdFilter hit/miss envelopes
 *   - the three behaviors mock mode gained in the unfork (turbo-earn,
 *     auto-fill, emergency fill) actually execute on the shared path
 *   - cleanupStaleMetadata runs only when injected (null in mock mode — the
 *     un-namespaced shared store must never be purged by mock ids)
 */

jest.mock('../../src/ts/core/settings', () => ({
    scenarioSubjectAvailable: jest.fn(() => true),
    scenarioSubjectReason: jest.fn(() => null),
    getEffectiveSetting: jest.fn(() => false),
    getEntryPins: jest.fn(() => ({ boost: null, turbo: null })),
    consumeChosenPhotos: jest.fn(() => false),
}));

jest.mock('../../src/ts/core/services/VotingLogic', () => ({
    resolvePin: jest.fn(() => ({ state: 'none' })),
    isWithinEmergencyWindow: jest.fn(() => false),
    shouldPlayAutoTurbo: jest.fn(() => false),
    isTurboEarnSaved: jest.fn(() => false),
    orderDeadlineActions: jest.fn(() => []),
    shouldApplyBoost: jest.fn(() => false),
    resolveBoostFillNewMode: jest.fn(() => 'no'),
    shouldApplyTurbo: jest.fn(() => ({ apply: false })),
    getEffectiveBoostTime: jest.fn(() => 3600),
    evaluateVotingDecision: jest.fn(() => ({ shouldVote: false, voteReason: 'test skip', targetExposure: 100 })),
}));

jest.mock('../../src/ts/core/services/autoFill', () => ({
    maybeAutoFillChallenge: jest.fn(async () => 'skipped'),
    resolveAutoSubmitDue: jest.fn(() => ({ due: false, status: 'skipped' })),
    maybeEmergencyFillChallenge: jest.fn(async () => 'skipped'),
    submitNewEntryForAction: jest.fn(async () => ({ ok: false, reason: 'none' })),
    reflectNewEntry: jest.fn(),
    reflectEntryFlag: jest.fn(),
}));

jest.mock('../../src/ts/core/services/visionVerifier', () => ({ hasBundledModel: jest.fn(async () => true) }));

jest.mock('../../src/ts/core/voting/cancellation', () => ({
    isCancelled: jest.fn(() => false),
    setCancelled: jest.fn(),
    reset: jest.fn(),
}));

import votingLogicModule = require('../../src/ts/core/services/VotingLogic');
const votingLogic = jest.mocked(votingLogicModule);
import visionModule = require('../../src/ts/core/services/visionVerifier');
const vision = jest.mocked(visionModule);
import settingsMockModule = require('../../src/ts/core/settings');
const settingsMock = jest.mocked(settingsMockModule);
import autoFillModule = require('../../src/ts/core/services/autoFill');
const autoFill = jest.mocked(autoFillModule);
import cancellationModule = require('../../src/ts/core/voting/cancellation');
const cancellation = jest.mocked(cancellationModule);
import { installHeadlessTestPlatform } from '../helpers/platform';
import type * as votingOrchestratorModule from '../../src/ts/core/services/votingOrchestrator';
import type * as challengeFixturesModule from '../helpers/challengeFixtures';
import type * as settingsModule from '../../src/ts/core/settings';
import type { Challenge, TurboGameResult } from '../../src/ts/core/types/gurushots';
import type { TurboGameOptions } from '../../src/ts/core/strategies/real/snapGame';
import type { CategoryLogger } from '../../src/ts/core/logger';
import logger = require('../../src/ts/core/logger');
import type { VotingPassDeps } from '../../src/ts/core/types/votingPass';
import { __resetSnapModelHintForTests, playAutoTurbo } from '../../src/ts/core/services/votingOrchestrator/turbo';
import { createOperationRecord } from '../../src/ts/core/scenarios/runtime';
import type { PassContext } from '../../src/ts/core/services/votingOrchestrator/context';
import { claimTurboRun, releaseTurboRun } from '../../src/ts/core/services/turboRunLock';
import { recordManualTurboWin } from '../../src/ts/core/services/missions';
import { invalid } from '../helpers/invalid';
const { runVotingPass, isVotingPassRunning } =
    require('../../src/ts/core/services/votingOrchestrator') as typeof votingOrchestratorModule;
const { buildChallenge } = require('../helpers/challengeFixtures') as typeof challengeFixturesModule;

const NOW = Math.floor(Date.now() / 1000);

const makeChallenge = (over: Record<string, unknown> = {}) =>
    buildChallenge({
        id: 101,
        title: 'Orchestrated',
        close_time: NOW + 3600,
        member: {
            boost: { state: 'LOCKED', timeout: 0 },
            ranking: { entries: [], exposure: { exposure_factor: 100 } },
        },
        ...over,
    });

const makeApi = (challenges: Challenge[]) => ({
    getActiveChallenges: jest.fn(async () => ({ challenges })),
    getVoteImages: jest.fn(async () => ({ images: [{ id: 'i1' }] })),
    submitVotes: jest.fn(async () => ({ success: true })),
    applyBoost: jest.fn(async () => ({ success: true })),
    applyBoostToEntry: jest.fn(async () => ({ success: true })),
    applyTurbo: jest.fn(async () => ({ ok: true })),
    getEligiblePhotos: jest.fn(async () => ({ images: [] })),
    submitToChallenge: jest.fn(async () => ({ success: true })),
    runTurboGame: jest.fn(
        async (_challenge: Challenge, _token: string, _options?: TurboGameOptions): Promise<TurboGameResult> => ({
            kind: 'classic',
            played: 1,
            correct: 1,
            flipped: 0,
            doubleFailed: 0,
            won: true,
        }),
    ),
});

const deps = (api: ReturnType<typeof makeApi>, over: Partial<VotingPassDeps> = {}) => ({
    api: invalid<VotingPassDeps['api']>(api),
    cleanupStaleMetadata: null,
    interChallengeDelay: () => 0,
    ...over,
});

beforeEach(() => {
    jest.clearAllMocks();
    cancellation.isCancelled.mockReturnValue(false);
    votingLogic.shouldPlayAutoTurbo.mockReturnValue(false);
    votingLogic.orderDeadlineActions.mockReturnValue([]);
    votingLogic.evaluateVotingDecision.mockReturnValue(
        invalid({
            shouldVote: false,
            voteReason: 'test skip',
            targetExposure: 100,
        }),
    );
});

describe('pass activity (what the local-data wipe refuses to run beneath)', () => {
    test('a pass is running while it works, and not once it has finished', async () => {
        const api = makeApi([makeChallenge()]);
        let during: boolean | null = null;
        api.getActiveChallenges.mockImplementation(async () => {
            during = isVotingPassRunning();
            return { challenges: [makeChallenge()] };
        });

        expect(isVotingPassRunning()).toBe(false);
        await runVotingPass('tok', null, deps(api));

        expect(during).toBe(true);
        expect(isVotingPassRunning()).toBe(false);
    });

    test('a pass that fails does not stay marked as running', async () => {
        const api = makeApi([]);
        api.getActiveChallenges.mockRejectedValue(new Error('network down'));

        await runVotingPass('tok', null, deps(api));

        expect(isVotingPassRunning()).toBe(false);
    });

    test('a pass that ends early (no active challenges, a filter miss) does not stay marked either', async () => {
        await runVotingPass('tok', null, deps(makeApi([])));
        await runVotingPass('tok', '999', deps(makeApi([makeChallenge({ id: 1 })])));

        expect(isVotingPassRunning()).toBe(false);
    });
});

describe('envelopes', () => {
    test('challengeIdFilter miss returns failure but still carries the full list', async () => {
        const list = [makeChallenge({ id: 1 }), makeChallenge({ id: 2 })];
        const api = makeApi(list);
        const result = await runVotingPass('tok', '999', deps(api));
        expect(result.success).toBe(false);
        expect(result.error).toBe('Challenge 999 is not active');
        expect(result.challenges).toBe(list);
    });

    test('challengeIdFilter hit processes only the matching challenge but returns the full list', async () => {
        const list = [makeChallenge({ id: 1 }), makeChallenge({ id: 2 })];
        const api = makeApi(list);
        const result = await runVotingPass('tok', 2, deps(api));
        expect(result.success).toBe(true);
        expect(result.challenges).toBe(list);
        expect(votingLogic.evaluateVotingDecision).toHaveBeenCalledTimes(1);
        expect(votingLogic.evaluateVotingDecision.mock.calls[0][0].id).toBe(2);
    });

    test('an endpoint throw resolves to the failure envelope, never a rejection', async () => {
        const api = makeApi([]);
        api.getActiveChallenges.mockRejectedValue(new Error('network down'));
        const result = await runVotingPass('tok', null, deps(api));
        expect(result).toEqual({ success: false, error: 'network down' });
    });
});

describe('metadata cleanup injection', () => {
    test('runs the injected cleanup against the FULL list before filtering', async () => {
        const list = [makeChallenge({ id: 1 }), makeChallenge({ id: 2 })];
        const api = makeApi(list);
        const cleanup = jest.fn(() => true);
        await runVotingPass('tok', 2, deps(api, { cleanupStaleMetadata: cleanup }));
        expect(cleanup).toHaveBeenCalledWith(['1', '2'], false);
    });
});

describe('deadline-action dispatch', () => {
    test('actions run sequentially in orderDeadlineActions order', async () => {
        const api = makeApi([makeChallenge()]);
        const order: string[] = [];
        votingLogic.orderDeadlineActions.mockReturnValue(
            invalid([{ action: 'autoSubmit' }, { action: 'emergencySubmit' }, { action: 'turbo' }]),
        );
        autoFill.maybeAutoFillChallenge.mockImplementation(async () => {
            order.push('autoSubmit');
            return 'skipped';
        });
        autoFill.maybeEmergencyFillChallenge.mockImplementation(async () => {
            order.push('emergencySubmit');
            return 'skipped';
        });
        votingLogic.shouldApplyTurbo.mockImplementation(() => {
            order.push('turbo');
            return invalid({ apply: false });
        });

        await runVotingPass('tok', null, deps(api));
        expect(order).toEqual(['autoSubmit', 'emergencySubmit', 'turbo']);
    });

    test('an unknown action key degrades to a skip instead of throwing', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'somethingNew' }]));
        const result = await runVotingPass('tok', null, deps(api));
        expect(result.success).toBe(true);
    });
});

describe('mock-parity behaviors on the shared path', () => {
    test('turbo-earn plays the mini-game ahead of deadline actions when eligible', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        await runVotingPass('tok', null, deps(api));
        expect(api.runTurboGame).toHaveBeenCalledTimes(1);
    });

    describe('what a try at the Turbo game came to, and the record of it', () => {
        const passFor = (api: ReturnType<typeof makeApi>, over: Record<string, unknown> = {}) =>
            invalid<PassContext>({
                token: 'tok',
                api,
                missions: null,
                refreshMissionNeeds: null,
                turboSnapshot: 0,
                snapGames: { played: 0 },
                ...over,
            });

        test('a game that is played answers whether it won, and is recorded for the challenge', async () => {
            const operations = createOperationRecord();
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            const challenge = makeChallenge();
            await expect(playAutoTurbo(challenge, NOW, passFor(makeApi([]), { operations }))).resolves.toEqual({
                kind: 'played',
                won: true,
            });
            expect(operations.has('earn', '101')).toBe(true);
            // (a pass that keeps no record plays the same)
            await expect(playAutoTurbo(challenge, NOW, passFor(makeApi([])))).resolves.toEqual({
                kind: 'played',
                won: true,
            });
        });

        test('the normal automation asks for the Auto-Play Turbo switch; a direct game does not, and keeps every other rule', async () => {
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            await playAutoTurbo(makeChallenge(), NOW, passFor(makeApi([])));
            expect(votingLogic.shouldPlayAutoTurbo).toHaveBeenLastCalledWith(expect.anything(), NOW, {});
            await playAutoTurbo(makeChallenge(), NOW, passFor(makeApi([])), { direct: true });
            expect(votingLogic.shouldPlayAutoTurbo).toHaveBeenLastCalledWith(expect.anything(), NOW, { direct: true });

            // a direct Snap game still needs the vision model, and is still one per pass
            const snap = makeChallenge({ member: { turbo: { state: 'FREE', mode: 'snap' } } });
            vision.hasBundledModel.mockResolvedValueOnce(false);
            await expect(playAutoTurbo(snap, NOW, passFor(makeApi([])), { direct: true })).resolves.toEqual({
                kind: 'refused',
                reason: 'a Snap turbo needs the vision model',
            });
            await expect(
                playAutoTurbo(snap, NOW, passFor(makeApi([]), { snapGames: { played: 1 } }), { direct: true }),
            ).resolves.toEqual({ kind: 'refused', reason: 'a Snap turbo is played once a pass' });
        });

        test('a game that is lost is played all the same', async () => {
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            const api = makeApi([]);
            api.runTurboGame.mockResolvedValueOnce({
                kind: 'classic',
                played: 1,
                correct: 0,
                flipped: 0,
                doubleFailed: 1,
                won: false,
            });
            await expect(playAutoTurbo(makeChallenge(), NOW, passFor(api))).resolves.toEqual({
                kind: 'played',
                won: false,
            });
        });

        test('a game that throws is a failed one, and is not recorded', async () => {
            const operations = createOperationRecord();
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            const api = makeApi([]);
            api.runTurboGame.mockRejectedValueOnce(new Error('network'));
            await expect(playAutoTurbo(makeChallenge(), NOW, passFor(api, { operations }))).resolves.toEqual({
                kind: 'failed',
            });
            expect(operations.has('earn', '101')).toBe(false);
        });

        test('a game the rules do not call for is refused, with the reason', async () => {
            const api = makeApi([]);
            await expect(playAutoTurbo(makeChallenge(), NOW, passFor(api))).resolves.toEqual({
                kind: 'refused',
                reason: 'the turbo cannot be played now',
            });
            expect(api.runTurboGame).not.toHaveBeenCalled();
        });

        test('a game another run holds is refused too', async () => {
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            expect(claimTurboRun(101)).toBe(true);
            try {
                await expect(playAutoTurbo(makeChallenge(), NOW, passFor(makeApi([])))).resolves.toEqual({
                    kind: 'refused',
                    reason: 'a turbo game is already running for this challenge',
                });
            } finally {
                releaseTurboRun(101, 'automatic');
            }
        });
    });

    describe('Snap games', () => {
        const SNAP_MEMBER = { turbo: { state: 'FREE', mode: 'snap' } };
        const snapChallenge = (id: number) => makeChallenge({ id, member: SNAP_MEMBER });
        const snapWon = {
            kind: 'snap',
            answered: 10,
            total: 10,
            meanAgreement: 72.4,
            won: true,
            stopReason: 'completed',
        } as const;
        const earnSummaries = () =>
            jest
                .mocked(logger.withCategory)
                .mock.results.flatMap((r) =>
                    jest
                        .mocked(r.value as CategoryLogger)
                        .endOperation.mock.calls.filter(([id]) => String(id).startsWith('turbo-earn-')),
                );

        test('plays at most one Snap game per pass, and the next pass plays one again', async () => {
            const api = makeApi([snapChallenge(1), snapChallenge(2)]);
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));
            expect(api.runTurboGame).toHaveBeenCalledTimes(1);
            expect(api.runTurboGame).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'tok', {
                isCancelled: expect.any(Function),
            });

            await runVotingPass('tok', null, deps(api));
            expect(api.runTurboGame).toHaveBeenCalledTimes(2);
        });

        test('the automatic run hands the game the voting-cancel flag', async () => {
            const api = makeApi([snapChallenge(1)]);
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            const options = api.runTurboGame.mock.calls[0][2];
            cancellation.isCancelled.mockReturnValue(true);
            expect(options?.isCancelled?.()).toBe(true);
            cancellation.isCancelled.mockReturnValue(false);
            expect(options?.isCancelled?.()).toBe(false);
        });

        test('a classic turbo is still played after the pass played its Snap game', async () => {
            const api = makeApi([snapChallenge(1), snapChallenge(2), makeChallenge({ id: 3 })]);
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            expect(api.runTurboGame.mock.calls.map(([challenge]) => challenge.id)).toEqual([1, 3]);
        });

        test('a Snap win marks the turbo WON, counts the mission down and logs the Snap summary', async () => {
            const challenge = snapChallenge(1);
            const api = makeApi([challenge]);
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };

            await runVotingPass('tok', null, deps(api, { missions }));

            expect(challenge.member?.turbo?.state).toBe('WON');
            expect(missions.turbo).toBe(0);
            expect(earnSummaries()).toEqual([
                ['turbo-earn-1', 'answered=10/10 meanAgreement=72% stopReason=completed won=true'],
            ]);
        });

        test('a Snap game that stopped early leaves the turbo as it was and says why', async () => {
            const challenge = snapChallenge(1);
            const api = makeApi([challenge]);
            api.runTurboGame.mockResolvedValue({
                kind: 'snap',
                answered: 3,
                total: 10,
                meanAgreement: null,
                won: false,
                stopReason: 'judge-failed',
            });
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            expect(challenge.member?.turbo?.state).toBe('FREE');
            expect(earnSummaries()).toEqual([
                ['turbo-earn-1', 'answered=3/10 meanAgreement=n/a stopReason=judge-failed won=false'],
            ]);
        });

        test('a Snap game that answered nothing leaves the pass its Snap slot', async () => {
            const api = makeApi([snapChallenge(1), snapChallenge(2)]);
            api.runTurboGame.mockResolvedValueOnce({
                kind: 'snap',
                answered: 0,
                total: 10,
                meanAgreement: null,
                won: false,
                stopReason: 'request-failed',
            });
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            expect(api.runTurboGame.mock.calls.map(([challenge]) => challenge.id)).toEqual([1, 2]);
        });

        test('a Snap game that answered some photos but did not win takes the pass its Snap slot', async () => {
            const api = makeApi([snapChallenge(1), snapChallenge(2)]);
            api.runTurboGame.mockResolvedValueOnce({
                kind: 'snap',
                answered: 3,
                total: 10,
                meanAgreement: 60,
                won: false,
                stopReason: 'judge-failed',
            });
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            expect(api.runTurboGame.mock.calls.map(([challenge]) => challenge.id)).toEqual([1]);
        });

        test('an unclear Snap answer takes the Snap slot although none is known to have landed', async () => {
            const api = makeApi([snapChallenge(1), snapChallenge(2)]);
            api.runTurboGame.mockResolvedValueOnce({
                kind: 'snap',
                answered: 0,
                total: 10,
                meanAgreement: null,
                won: false,
                stopReason: 'vote-unclear',
            });
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            expect(api.runTurboGame.mock.calls.map(([challenge]) => challenge.id)).toEqual([1]);
        });

        test.each([
            ['classic', undefined],
            ['snap', SNAP_MEMBER],
        ])('a turbo closing in 5 minutes is played (%s)', async (_mode, member) => {
            const api = makeApi([makeChallenge({ id: 1, close_time: NOW + 300, member })]);
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            expect(api.runTurboGame).toHaveBeenCalledTimes(1);
        });

        test('a Snap game is not started in the Android headless service', async () => {
            const api = makeApi([snapChallenge(1), makeChallenge({ id: 2 })]);
            api.runTurboGame.mockResolvedValue(snapWon);
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            installHeadlessTestPlatform();

            await runVotingPass('tok', null, deps(api));

            expect(api.runTurboGame.mock.calls.map(([challenge]) => challenge.id)).toEqual([2]);
        });

        describe('in a build without the vision model', () => {
            const infoLines = () =>
                jest
                    .mocked(logger.withCategory)
                    .mock.results.flatMap((r) =>
                        jest.mocked(r.value as CategoryLogger).info.mock.calls.map((call) => String(call[0])),
                    );
            const startedEarns = () =>
                jest
                    .mocked(logger.withCategory)
                    .mock.results.flatMap((r) =>
                        jest
                            .mocked(r.value as CategoryLogger)
                            .startOperation.mock.calls.filter(([id]) => String(id).startsWith('turbo-earn-')),
                    );

            beforeEach(() => {
                __resetSnapModelHintForTests();
                vision.hasBundledModel.mockResolvedValue(false);
                votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
            });
            afterEach(() => {
                vision.hasBundledModel.mockResolvedValue(true);
                settingsMock.getEffectiveSetting.mockReturnValue(false);
            });

            test('with snapYesWithoutModel off a Snap turbo is left alone, with one info hint per process', async () => {
                const api = makeApi([snapChallenge(1), makeChallenge({ id: 2 })]);
                api.runTurboGame.mockResolvedValue(snapWon);

                await runVotingPass('tok', null, deps(api));
                await runVotingPass('tok', null, deps(api));

                // Only the classic turbo is played, once per pass.
                expect(api.runTurboGame.mock.calls.map(([challenge]) => challenge.id)).toEqual([2, 2]);
                expect(startedEarns().map(([id]) => id)).toEqual(['turbo-earn-2', 'turbo-earn-2']);
                expect(infoLines().filter((line) => line.includes('Snap turbos need the vision model'))).toEqual([
                    'Snap turbos need the vision model, which this build does not include; turn on "Play Snap without the vision model" (snapYesWithoutModel) to play them',
                ]);
            });

            test('with snapYesWithoutModel on the Snap turbo is played', async () => {
                settingsMock.getEffectiveSetting.mockImplementation((key) => key === 'snapYesWithoutModel');
                const api = makeApi([snapChallenge(1)]);
                api.runTurboGame.mockResolvedValue(snapWon);

                await runVotingPass('tok', null, deps(api));

                expect(api.runTurboGame).toHaveBeenCalledTimes(1);
                expect(infoLines().filter((line) => line.includes('Snap turbos need the vision model'))).toEqual([]);
            });
        });

        test('a classic result keeps the classic summary', async () => {
            const api = makeApi([makeChallenge()]);
            api.runTurboGame.mockResolvedValue({
                kind: 'classic',
                played: 6,
                correct: 6,
                flipped: 1,
                doubleFailed: 0,
                won: true,
            });
            votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

            await runVotingPass('tok', null, deps(api));

            expect(earnSummaries()).toEqual([
                ['turbo-earn-101', 'played=6 correct=6 flipped=1 doubleFailed=0 won=true'],
            ]);
        });
    });

    test('a Turbo won when application is due is applied in the same pass', async () => {
        const challenge = makeChallenge({
            close_time: NOW + 600,
            member: {
                turbo: { state: 'FREE' },
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: { entries: [{ id: 'entry-1' }], exposure: { exposure_factor: 100 } },
            },
        });
        const api = makeApi([challenge]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'turbo' }]));
        votingLogic.shouldApplyTurbo.mockImplementation((current) => ({
            apply: current.member?.turbo?.state === 'WON',
            imageId: 'entry-1',
            fillNew: false,
            reason: 'apply window open',
        }));

        await runVotingPass('tok', null, deps(api));

        expect(api.runTurboGame).toHaveBeenCalledTimes(1);
        expect(api.applyTurbo).toHaveBeenCalledWith(101, 'entry-1', 'tok');
        expect(api.runTurboGame.mock.invocationCallOrder[0]).toBeLessThan(api.applyTurbo.mock.invocationCallOrder[0]);
    });

    test('a Turbo that was not won is not applied when application is due', async () => {
        const challenge = makeChallenge({
            member: { turbo: { state: 'FREE' }, ranking: { entries: [{ id: 'entry-1' }] } },
        });
        const api = makeApi([challenge]);
        api.runTurboGame.mockResolvedValue({
            kind: 'classic',
            played: 1,
            correct: 0,
            flipped: 1,
            doubleFailed: 0,
            won: false,
        });
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'turbo' }]));
        votingLogic.shouldApplyTurbo.mockImplementation((current) => ({
            apply: current.member?.turbo?.state === 'WON',
            imageId: 'entry-1',
            fillNew: false,
            reason: 'apply window open',
        }));

        await runVotingPass('tok', null, deps(api));

        expect(challenge.member?.turbo?.state).toBe('FREE');
        expect(api.applyTurbo).not.toHaveBeenCalled();
    });

    test('a confirmed Turbo win tolerates a missing member payload', async () => {
        const api = makeApi([makeChallenge({ member: undefined })]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(true);
        expect(api.runTurboGame).toHaveBeenCalledTimes(1);
    });

    test('an autovote cycle skips a mini-game already claimed by a manual run', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        expect(claimTurboRun(101)).toBe(true);
        try {
            await runVotingPass('tok', null, deps(api));
            expect(api.runTurboGame).not.toHaveBeenCalled();
        } finally {
            releaseTurboRun(101, 'manual');
        }
        await runVotingPass('tok', null, deps(api));
        expect(api.runTurboGame).toHaveBeenCalledTimes(1);
    });

    test('manual play after the active-list fetch invalidates that challenge for this cycle', async () => {
        const api = makeApi([makeChallenge({ id: 101 }), makeChallenge({ id: 102 })]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        const cleanup = jest.fn(() => {
            expect(claimTurboRun(101)).toBe(true);
            releaseTurboRun(101, 'manual');
            return true;
        });
        await runVotingPass('tok', null, deps(api, { cleanupStaleMetadata: cleanup }));
        expect(api.runTurboGame).toHaveBeenCalledTimes(1);
        expect(api.runTurboGame).toHaveBeenCalledWith(expect.objectContaining({ id: 102 }), 'tok', {
            isCancelled: expect.any(Function),
        });

        await runVotingPass('tok', null, deps(api));
        expect(api.runTurboGame).toHaveBeenCalledTimes(3);
    });

    test('a turbo saved for a mission is not earned while no turbo mission wants it', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockReturnValueOnce(true);
        const missions = { join: 0, fill: 0, turbo: 0, boost: 0, vote: 0 };
        await runVotingPass('tok', null, deps(api, { missions }));
        expect(api.runTurboGame).not.toHaveBeenCalled();
    });

    test('with Save Turbos for Missions on and no turbo mission, a game in progress is played and a free one is not', async () => {
        const { isTurboEarnSaved } = jest.requireActual<typeof votingLogicModule>(
            '../../src/ts/core/services/VotingLogic',
        );
        const settings = jest.mocked(require('../../src/ts/core/settings') as typeof settingsModule);
        const turboChallenge = (id: number, state: string) =>
            makeChallenge({
                id,
                close_time: NOW + 100_000,
                member: { boost: { state: 'LOCKED', timeout: 0 }, turbo: { state, mode: 'classic' } },
            });
        const api = makeApi([turboChallenge(1, 'FREE'), turboChallenge(2, 'IN_PROGRESS')]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockImplementation(isTurboEarnSaved);
        settings.getEffectiveSetting.mockImplementation((key: string) =>
            key === 'missionSaveTurbos' ? true : key === 'turboTime' ? 7200 : false,
        );
        const missions = { join: 0, fill: 0, turbo: 0, boost: 0, vote: 0 };
        try {
            await runVotingPass('tok', null, deps(api, { missions }));
            expect(api.runTurboGame).toHaveBeenCalledTimes(1);
            expect(api.runTurboGame).toHaveBeenCalledWith(expect.objectContaining({ id: 2 }), 'tok', {
                isCancelled: expect.any(Function),
            });
        } finally {
            votingLogic.isTurboEarnSaved.mockReturnValue(false);
            settings.getEffectiveSetting.mockImplementation(() => false);
        }
    });

    test('an in-progress game refreshes the mission count before it is played and counts down on a win', async () => {
        const api = makeApi([
            makeChallenge({
                id: 1,
                close_time: NOW + 100_000,
                member: { boost: { state: 'LOCKED', timeout: 0 }, turbo: { state: 'IN_PROGRESS', mode: 'classic' } },
            }),
        ]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        const missions = { join: 0, fill: 0, turbo: 3, boost: 0, vote: 0 };
        const refreshMissionNeeds = jest.fn(async () => ({ join: 0, fill: 0, turbo: 2, boost: 0, vote: 0 }));
        await runVotingPass('tok', null, deps(api, { missions, refreshMissionNeeds }));
        expect(api.runTurboGame).toHaveBeenCalledTimes(1);
        expect(refreshMissionNeeds).toHaveBeenCalledTimes(1);
        expect(missions.turbo).toBe(1);
    });

    test('an in-progress game is still played when the mission count cannot be refreshed', async () => {
        const { isTurboEarnSaved } = jest.requireActual<typeof votingLogicModule>(
            '../../src/ts/core/services/VotingLogic',
        );
        const settings = jest.mocked(require('../../src/ts/core/settings') as typeof settingsModule);
        const api = makeApi([
            makeChallenge({
                id: 1,
                close_time: NOW + 100_000,
                member: { boost: { state: 'LOCKED', timeout: 0 }, turbo: { state: 'IN_PROGRESS', mode: 'classic' } },
            }),
        ]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockImplementation(isTurboEarnSaved);
        settings.getEffectiveSetting.mockImplementation((key: string) =>
            key === 'missionSaveTurbos' ? true : key === 'turboTime' ? 7200 : false,
        );
        const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
        const refreshMissionNeeds = jest.fn(async () => null);
        try {
            await runVotingPass('tok', null, deps(api, { missions, refreshMissionNeeds }));
            expect(api.runTurboGame).toHaveBeenCalledTimes(1);
            expect(refreshMissionNeeds).toHaveBeenCalledTimes(1);
            expect(missions.turbo).toBe(0);
        } finally {
            votingLogic.isTurboEarnSaved.mockReturnValue(false);
            settings.getEffectiveSetting.mockImplementation(() => false);
        }
    });

    test('an active turbo mission earns a saved turbo and a win counts it down', async () => {
        const api = makeApi([makeChallenge({ id: 1 }), makeChallenge({ id: 2 })]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockReturnValue(true);
        api.runTurboGame
            .mockResolvedValueOnce({ kind: 'classic', played: 6, correct: 5, flipped: 0, doubleFailed: 1, won: false })
            .mockResolvedValueOnce({ kind: 'classic', played: 6, correct: 6, flipped: 0, doubleFailed: 0, won: true });
        const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
        await runVotingPass('tok', null, deps(api, { missions }));
        expect(api.runTurboGame).toHaveBeenCalledTimes(2);
        expect(missions.turbo).toBe(0);
        votingLogic.isTurboEarnSaved.mockReturnValue(false);
    });

    test('an active turbo mission earns the soonest-ending challenge first', async () => {
        const later = makeChallenge({ id: 1, close_time: NOW + 7200 });
        const sooner = makeChallenge({ id: 2, close_time: NOW + 1800 });
        const list = [later, sooner];
        const api = makeApi(list);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockReturnValue(true);
        const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
        try {
            const result = await runVotingPass('tok', null, deps(api, { missions }));
            expect(api.runTurboGame).toHaveBeenCalledTimes(1);
            expect(api.runTurboGame).toHaveBeenCalledWith(sooner, 'tok', { isCancelled: expect.any(Function) });
            expect(missions.turbo).toBe(0);
            expect(result.challenges).toBe(list);
        } finally {
            votingLogic.isTurboEarnSaved.mockReturnValue(false);
        }
    });

    test('a malformed challenge does not stop a later turbo mission run', async () => {
        const sooner = makeChallenge({ id: 2, close_time: NOW + 1800 });
        const api = makeApi([invalid<Challenge>(null), sooner]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockReturnValue(true);
        const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
        try {
            const result = await runVotingPass('tok', null, deps(api, { missions }));
            expect(result.success).toBe(true);
            expect(api.runTurboGame).toHaveBeenCalledWith(sooner, 'tok', { isCancelled: expect.any(Function) });
        } finally {
            votingLogic.isTurboEarnSaved.mockReturnValue(false);
        }
    });

    test('a manual win during the pass saves the next challenge when one mission win remains', async () => {
        const api = makeApi([makeChallenge({ id: 1 }), makeChallenge({ id: 2 })]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockReturnValue(true);
        api.runTurboGame.mockImplementation(async () => {
            recordManualTurboWin('tok');
            return { kind: 'classic' as const, played: 1, correct: 0, flipped: 1, doubleFailed: 0, won: false };
        });
        const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
        try {
            await runVotingPass('tok', null, deps(api, { missions }));
            expect(api.runTurboGame).toHaveBeenCalledTimes(1);
            expect(api.runTurboGame).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'tok', {
                isCancelled: expect.any(Function),
            });
            expect(missions.turbo).toBe(0);
            missions.turbo = 1;
            recordManualTurboWin('tok');
            expect(missions.turbo).toBe(1);
        } finally {
            votingLogic.isTurboEarnSaved.mockReturnValue(false);
        }
    });

    test('a headless pass refreshes mission wins before each saved Turbo decision', async () => {
        const api = makeApi([makeChallenge({ id: 1 }), makeChallenge({ id: 2 })]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockReturnValue(true);
        api.runTurboGame.mockResolvedValue({
            kind: 'classic',
            played: 1,
            correct: 0,
            flipped: 1,
            doubleFailed: 0,
            won: false,
        });
        const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
        const refreshMissionNeeds = jest
            .fn()
            .mockResolvedValueOnce({ join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 })
            .mockResolvedValueOnce({ join: 0, fill: 0, turbo: 0, boost: 0, vote: 0 });
        try {
            await runVotingPass('tok', null, deps(api, { missions, refreshMissionNeeds }));
            expect(refreshMissionNeeds).toHaveBeenCalledTimes(2);
            expect(api.runTurboGame).toHaveBeenCalledTimes(1);
            expect(api.runTurboGame).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 'tok', {
                isCancelled: expect.any(Function),
            });
            expect(missions.turbo).toBe(0);
        } finally {
            votingLogic.isTurboEarnSaved.mockReturnValue(false);
        }
    });

    test('a headless pass keeps a saved Turbo when mission progress cannot be refreshed', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        votingLogic.isTurboEarnSaved.mockReturnValue(true);
        const missions = { join: 0, fill: 0, turbo: 1, boost: 0, vote: 0 };
        const refreshMissionNeeds = jest.fn(async () => null);
        try {
            await runVotingPass('tok', null, deps(api, { missions, refreshMissionNeeds }));
            expect(api.runTurboGame).not.toHaveBeenCalled();
            expect(missions.turbo).toBe(1);
        } finally {
            votingLogic.isTurboEarnSaved.mockReturnValue(false);
        }
    });

    test('a turbo won outside a mission still counts toward one', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.shouldPlayAutoTurbo.mockReturnValue(true);
        const missions = { join: 0, fill: 0, turbo: 0, boost: 0, vote: 0 };
        await runVotingPass('tok', null, deps(api, { missions }));
        expect(api.runTurboGame).toHaveBeenCalledTimes(1);
        expect(missions.turbo).toBe(0);
    });

    test('auto-fill executes with the injected endpoint pair', async () => {
        const challenge = makeChallenge();
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'autoSubmit' }]));
        await runVotingPass('tok', null, deps(api));
        expect(autoFill.maybeAutoFillChallenge).toHaveBeenCalledWith(
            challenge,
            'tok',
            expect.any(Number),
            expect.objectContaining({
                getEligiblePhotos: api.getEligiblePhotos,
                submitToChallenge: api.submitToChallenge,
                getActiveChallenges: api.getActiveChallenges,
            }),
        );
    });

    test('emergency fill executes with the injected endpoint pair', async () => {
        const challenge = makeChallenge();
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'emergencySubmit' }]));
        await runVotingPass('tok', null, deps(api));
        expect(autoFill.maybeEmergencyFillChallenge).toHaveBeenCalledWith(
            challenge,
            'tok',
            expect.any(Number),
            expect.objectContaining({
                getEligiblePhotos: api.getEligiblePhotos,
                submitToChallenge: api.submitToChallenge,
                getActiveChallenges: api.getActiveChallenges,
            }),
        );
    });

    // The two fill-new sites had no deps-shape coverage at all — a forgotten
    // getActiveChallenges there would silently keep boost/turbo fill-new on
    // stale pass-start data (no pre-submit live re-check).
    test('boost fill-new passes getActiveChallenges for the pre-submit live re-check', async () => {
        const settings = jest.mocked(require('../../src/ts/core/settings') as typeof settingsModule);
        const challenge = makeChallenge({
            member: {
                boost: { state: 'AVAILABLE', timeout: NOW + 600 },
                ranking: { entries: [], exposure: { exposure_factor: 100 } },
            },
        });
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'boost' }]));
        votingLogic.shouldApplyBoost.mockReturnValue(true);
        votingLogic.resolveBoostFillNewMode.mockReturnValue('always');
        settings.getEffectiveSetting.mockImplementation((key) => key === 'boostNewSubmit');
        try {
            await runVotingPass('tok', null, deps(api));
            expect(autoFill.submitNewEntryForAction).toHaveBeenCalledWith(
                challenge,
                'tok',
                expect.objectContaining({
                    getEligiblePhotos: api.getEligiblePhotos,
                    submitToChallenge: api.submitToChallenge,
                    getActiveChallenges: api.getActiveChallenges,
                }),
            );
        } finally {
            settings.getEffectiveSetting.mockImplementation(() => false);
        }
    });

    test('turbo fill-new passes getActiveChallenges for the pre-submit live re-check', async () => {
        const challenge = makeChallenge();
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'turbo' }]));
        votingLogic.shouldApplyTurbo.mockReturnValue(invalid({ apply: true, fillNew: true, imageId: null }));
        await runVotingPass('tok', null, deps(api));
        expect(autoFill.submitNewEntryForAction).toHaveBeenCalledWith(
            challenge,
            'tok',
            expect.objectContaining({
                getEligiblePhotos: api.getEligiblePhotos,
                submitToChallenge: api.submitToChallenge,
                getActiveChallenges: api.getActiveChallenges,
            }),
        );
    });

    test('a boost and a turbo the pass applies are recorded for the challenge, and the pass records nothing it did not do', async () => {
        const operations = createOperationRecord();
        const challenge = makeChallenge({
            member: {
                boost: { state: 'AVAILABLE_KEY', timeout: NOW + 600 },
                ranking: { entries: [{ id: 'e1', votes: 1 }], exposure: { exposure_factor: 100 } },
            },
        });
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'boost' }, { action: 'turbo' }]));
        votingLogic.shouldApplyBoost.mockReturnValue(true);
        votingLogic.resolveBoostFillNewMode.mockReturnValue('always');
        votingLogic.shouldApplyTurbo.mockReturnValue(invalid({ apply: true, fillNew: false, imageId: 'e1' }));
        autoFill.submitNewEntryForAction.mockResolvedValue(invalid({ ok: true, imageId: 'n1' }));
        try {
            await runVotingPass('tok', null, deps(api, { operations }));
            expect(api.applyBoostToEntry).toHaveBeenCalledTimes(1);
            expect(api.applyTurbo).toHaveBeenCalledTimes(1);
            expect(operations.has('boost', '101')).toBe(true);
            expect(operations.has('turbo', '101')).toBe(true);
            expect(operations.has('submit', '101')).toBe(false);

            // done for the challenge already (by a scenario action): the pass applies neither again
            api.applyBoostToEntry.mockClear();
            api.applyTurbo.mockClear();
            await runVotingPass('tok', null, deps(api, { operations }));
            expect(api.applyBoostToEntry).not.toHaveBeenCalled();
            expect(api.applyTurbo).not.toHaveBeenCalled();
        } finally {
            votingLogic.shouldApplyBoost.mockReturnValue(false);
            votingLogic.resolveBoostFillNewMode.mockReturnValue('no');
            votingLogic.shouldApplyTurbo.mockReturnValue(invalid({ apply: false }));
            autoFill.submitNewEntryForAction.mockResolvedValue(invalid({ ok: false, reason: 'none' }));
        }
    });

    // When the live re-check says the challenge left the active list, the
    // fill-new callers must NOT fire the fallback apply — it is a known-doomed
    // call that would only add a second failure log.
    test('boost fill-new challenge-gone → no fallback applyBoost call', async () => {
        const settings = jest.mocked(require('../../src/ts/core/settings') as typeof settingsModule);
        const challenge = makeChallenge({
            member: {
                boost: { state: 'AVAILABLE', timeout: NOW + 600 },
                ranking: { entries: [], exposure: { exposure_factor: 100 } },
            },
        });
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'boost' }]));
        votingLogic.shouldApplyBoost.mockReturnValue(true);
        votingLogic.resolveBoostFillNewMode.mockReturnValue('always');
        autoFill.submitNewEntryForAction.mockResolvedValueOnce({ ok: false, imageId: null, reason: 'challenge-gone' });
        settings.getEffectiveSetting.mockImplementation((key) => key === 'boostNewSubmit');
        try {
            const result = await runVotingPass('tok', null, deps(api));
            expect(result.success).toBe(true);
            expect(api.applyBoost).not.toHaveBeenCalled();
            expect(api.applyBoostToEntry).not.toHaveBeenCalled();
        } finally {
            settings.getEffectiveSetting.mockImplementation(() => false);
        }
    });

    test('turbo fill-new challenge-gone → no fallback applyTurbo call', async () => {
        const challenge = makeChallenge();
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'turbo' }]));
        votingLogic.shouldApplyTurbo.mockReturnValue(invalid({ apply: true, fillNew: true, imageId: 'existing-1' }));
        autoFill.submitNewEntryForAction.mockResolvedValueOnce({ ok: false, imageId: null, reason: 'challenge-gone' });
        const result = await runVotingPass('tok', null, deps(api));
        expect(result.success).toBe(true);
        expect(api.applyTurbo).not.toHaveBeenCalled();
    });

    // Exactly-once reflection contract: submitNewEntryForAction deliberately
    // does NOT reflect internally (pinned in tests/services/autoFill.test.ts)
    // — the orchestrator is the one and only place that reflects a successful
    // fill-new. If reflection ever moved inside submitNewEntryForAction these
    // sites would reflect twice, duplicating the entry in
    // challenge.member.ranking.entries and corrupting getSlotsRemaining plus
    // boost/turbo entry selection for the rest of the pass.
    test('boost fill-new success → reflectNewEntry called exactly once with the submitted id', async () => {
        const settings = jest.mocked(require('../../src/ts/core/settings') as typeof settingsModule);
        const challenge = makeChallenge({
            member: {
                boost: { state: 'AVAILABLE', timeout: NOW + 600 },
                ranking: { entries: [], exposure: { exposure_factor: 100 } },
            },
        });
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'boost' }]));
        votingLogic.shouldApplyBoost.mockReturnValue(true);
        votingLogic.resolveBoostFillNewMode.mockReturnValue('always');
        autoFill.submitNewEntryForAction.mockResolvedValueOnce({ ok: true, imageId: 'fresh-1', reason: 'submitted' });
        settings.getEffectiveSetting.mockImplementation((key) => key === 'boostNewSubmit');
        try {
            await runVotingPass('tok', null, deps(api));
            expect(autoFill.reflectNewEntry).toHaveBeenCalledTimes(1);
            expect(autoFill.reflectNewEntry).toHaveBeenCalledWith(challenge, 'fresh-1');
            expect(api.applyBoostToEntry).toHaveBeenCalledWith('101', 'fresh-1', 'tok');
        } finally {
            settings.getEffectiveSetting.mockImplementation(() => false);
        }
    });

    test('turbo fill-new success → reflectNewEntry called exactly once with the submitted id', async () => {
        const challenge = makeChallenge();
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'turbo' }]));
        votingLogic.shouldApplyTurbo.mockReturnValue(invalid({ apply: true, fillNew: true, imageId: null }));
        autoFill.submitNewEntryForAction.mockResolvedValueOnce({ ok: true, imageId: 'fresh-2', reason: 'submitted' });
        await runVotingPass('tok', null, deps(api));
        expect(autoFill.reflectNewEntry).toHaveBeenCalledTimes(1);
        expect(autoFill.reflectNewEntry).toHaveBeenCalledWith(challenge, 'fresh-2');
    });

    // On-conflict turbo fill-new fires only when the sole entry is already
    // boosted (turbo can never share it). If the fresh submit then fails for a
    // non-gone reason, imageId stays null and the only existing entry is not a
    // valid fallback — applying turbo to it would fail with "already has Boost".
    // The orchestrator must skip cleanly and NOT call applyTurbo on that entry.
    test('turbo fill-new-on-conflict submit failure → skips without applyTurbo (no valid fallback)', async () => {
        const challenge = makeChallenge({
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                turbo: { state: 'WON' },
                ranking: { entries: [{ id: 'e1', boosted: true }], exposure: { exposure_factor: 100 } },
            },
        });
        const api = makeApi([challenge]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'turbo' }]));
        votingLogic.shouldApplyTurbo.mockReturnValue({
            apply: true,
            fillNew: true,
            imageId: null,
            reason: 'eligible (fill-new on conflict)',
        });
        autoFill.submitNewEntryForAction.mockResolvedValueOnce({ ok: false, imageId: null, reason: 'none' });
        const result = await runVotingPass('tok', null, deps(api));
        expect(result.success).toBe(true);
        expect(api.applyTurbo).not.toHaveBeenCalled();
        expect(autoFill.reflectNewEntry).not.toHaveBeenCalled();
    });
});

describe('cancellation checkpoints', () => {
    const CANCELLED = { success: false, message: 'Voting cancelled by user' };

    test('1: before processing a challenge', async () => {
        const api = makeApi([makeChallenge()]);
        cancellation.isCancelled.mockReturnValue(true);
        const result = await runVotingPass('tok', null, deps(api));
        expect(result).toMatchObject(CANCELLED);
        expect(votingLogic.evaluateVotingDecision).not.toHaveBeenCalled();
    });

    test('2: between deadline actions', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.orderDeadlineActions.mockReturnValue(invalid([{ action: 'autoSubmit' }]));
        cancellation.isCancelled.mockReturnValueOnce(false).mockReturnValue(true);
        const result = await runVotingPass('tok', null, deps(api));
        expect(result).toMatchObject(CANCELLED);
        expect(autoFill.maybeAutoFillChallenge).not.toHaveBeenCalled();
    });

    test('3: before voting starts', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.evaluateVotingDecision.mockReturnValue(
            invalid({
                shouldVote: true,
                voteReason: 'below threshold',
                targetExposure: 100,
            }),
        );
        cancellation.isCancelled.mockReturnValueOnce(false).mockReturnValue(true);
        const result = await runVotingPass('tok', null, deps(api));
        expect(result).toMatchObject(CANCELLED);
        expect(api.getVoteImages).not.toHaveBeenCalled();
    });

    test('4: after fetching images, before submitting votes', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.evaluateVotingDecision.mockReturnValue(
            invalid({
                shouldVote: true,
                voteReason: 'below threshold',
                targetExposure: 100,
            }),
        );
        cancellation.isCancelled.mockReturnValueOnce(false).mockReturnValueOnce(false).mockReturnValue(true);
        const result = await runVotingPass('tok', null, deps(api));
        expect(result).toMatchObject(CANCELLED);
        expect(api.getVoteImages).toHaveBeenCalled();
        expect(api.submitVotes).not.toHaveBeenCalled();
    });

    test('5: after submitting votes, before the inter-challenge delay', async () => {
        const api = makeApi([makeChallenge()]);
        votingLogic.evaluateVotingDecision.mockReturnValue(
            invalid({
                shouldVote: true,
                voteReason: 'below threshold',
                targetExposure: 100,
            }),
        );
        cancellation.isCancelled
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(false)
            .mockReturnValue(true);
        const result = await runVotingPass('tok', null, deps(api));
        expect(result).toMatchObject(CANCELLED);
        expect(api.submitVotes).toHaveBeenCalled();
    });
});

describe('voting path', () => {
    test('a failed vote pool read does not submit a vote', async () => {
        const api = makeApi([makeChallenge()]);
        api.getVoteImages.mockResolvedValue(invalid(null));
        votingLogic.evaluateVotingDecision.mockReturnValue(
            invalid({ shouldVote: true, voteReason: 'below threshold', targetExposure: 100 }),
        );

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(true);
        expect(api.submitVotes).not.toHaveBeenCalled();
    });

    test('votes to the evaluated target and paces via the injected delay', async () => {
        const api = makeApi([makeChallenge()]);
        const delayFn = jest.fn(() => 0);
        votingLogic.evaluateVotingDecision.mockReturnValue(
            invalid({
                shouldVote: true,
                voteReason: 'below threshold',
                targetExposure: 87,
            }),
        );
        const result = await runVotingPass('tok', null, deps(api, { interChallengeDelay: delayFn }));
        expect(result.success).toBe(true);
        expect(api.submitVotes).toHaveBeenCalledWith(
            expect.objectContaining({ images: expect.any(Array) }),
            'tok',
            87,
            undefined,
        );
        expect(delayFn).toHaveBeenCalledTimes(1);
    });
});

describe('voteOnNewEntry — gate, arm, record', () => {
    const settings = jest.mocked(require('../../src/ts/core/settings') as typeof settingsModule);

    /** Minimal in-memory tracker with call spies, matching the deps contract. */
    const makeTracker = (seed: Record<string, string[]> = {}) => {
        const store = new Map(Object.entries(seed));
        return {
            get: jest.fn((id: string) => (store.has(id) ? store.get(id)! : null)),
            set: jest.fn((id: string, ids: string[]) => store.set(id, [...ids])),
            store,
        };
    };

    /** A challenge carrying real entry objects, since detection reads their ids. */
    const withEntries = (ids: string[]) =>
        makeChallenge({
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: { entries: ids.map((id) => ({ id })), exposure: { exposure_factor: 100 } },
            },
        });

    /** The gate reads voteOnNewEntry off settings; everything else stays false. */
    const enableSetting = (value = true) =>
        settings.getEffectiveSetting.mockImplementation((key) => (key === 'voteOnNewEntry' ? value : false));

    const lastDecisionOptions = () => votingLogic.evaluateVotingDecision.mock.calls.at(-1)?.[2];

    beforeEach(() => {
        settings.getEffectiveSetting.mockImplementation(() => false);
    });

    test('setting off: the tracker is never read or written', async () => {
        const api = makeApi([withEntries(['a'])]);
        const tracker = makeTracker();

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(tracker.get).not.toHaveBeenCalled();
        expect(tracker.set).not.toHaveBeenCalled();
        expect(lastDecisionOptions()).toEqual({ hasNewEntry: false });
    });

    test('no entryTracker injected: feature is inert even with the setting on', async () => {
        enableSetting();
        const api = makeApi([withEntries(['a'])]);

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(true);
        expect(lastDecisionOptions()).toEqual({ hasNewEntry: false });
    });

    test('first sight records a baseline and does not force a vote', async () => {
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        const tracker = makeTracker();

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(lastDecisionOptions()).toEqual({ hasNewEntry: false });
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('an entry added between passes is detected on the next pass', async () => {
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        const tracker = makeTracker({ 101: ['a'] });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(lastDecisionOptions()).toEqual({ hasNewEntry: true });
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('an entry added by auto-fill within the same pass is detected in that pass', async () => {
        // The whole reason detection runs after the deadline runners: reflectNewEntry
        // mutates the shared challenge object, so the fill lands before the decision.
        enableSetting();
        const challenge = withEntries(['a']);
        const api = makeApi([challenge]);
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.orderDeadlineActions.mockReturnValue([{ action: 'autoSubmit', thresholdSec: 900 }]);
        autoFill.maybeAutoFillChallenge.mockImplementation(async (c) => {
            c.member!.ranking!.entries!.push({ id: 'fresh' });
            return 'submitted';
        });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(lastDecisionOptions()).toEqual({ hasNewEntry: true });
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'fresh']);
    });

    test('a reordered entries array is not a new entry and does not fire', async () => {
        enableSetting();
        const api = makeApi([withEntries(['b', 'a'])]);
        const tracker = makeTracker({ 101: ['a', 'b'] });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(lastDecisionOptions()).toEqual({ hasNewEntry: false });
    });

    test('a challenge with no usable entries array is skipped entirely', async () => {
        enableSetting();
        const challenge = makeChallenge();
        challenge.member!.ranking!.entries = undefined;
        const api = makeApi([challenge]);
        const tracker = makeTracker();

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(tracker.get).not.toHaveBeenCalled();
        expect(tracker.set).not.toHaveBeenCalled();
    });

    test('a forced vote that throws leaves the snapshot unwritten so the next pass retries', async () => {
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        api.submitVotes.mockRejectedValue(new Error('network went away'));
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: true,
            voteReason: 'new entry detected',
            targetExposure: 100,
            forcedByNewEntry: true,
        });

        const result = await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(result.success).toBe(true);
        expect(tracker.set).not.toHaveBeenCalled();
        expect(tracker.store.get('101')).toEqual(['a']); // still armed
    });

    test('a NON-forced vote that throws still records the snapshot', async () => {
        // Organic eligibility recurs by itself next cycle — there is no trigger to
        // preserve, so holding the snapshot back would only re-fire pointlessly.
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        api.submitVotes.mockRejectedValue(new Error('network went away'));
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: true,
            voteReason: 'below threshold',
            targetExposure: 100,
            forcedByNewEntry: false,
        });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('"no vote images" on a forced decision still records', async () => {
        // Not a throw: treating it as failure would force a getVoteImages call every
        // cycle forever on a challenge that never has any.
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        api.getVoteImages.mockResolvedValue(invalid({ images: null }));
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: true,
            voteReason: 'new entry detected',
            targetExposure: 100,
            forcedByNewEntry: true,
        });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('a blocked decision consumes the trigger and does not vote', async () => {
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: false,
            voteReason: 'boost-only mode enabled',
            targetExposure: 100,
            forcedByNewEntry: false,
        });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(api.submitVotes).not.toHaveBeenCalled();
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('a pause DEFERS the trigger instead of consuming it, and the vote lands once it lifts', async () => {
        // The voting pause is the one block that lifts into the NORMAL threshold
        // rule, which won't vote while exposure is at/above the trigger — so
        // consuming the trigger here would drop a photo submitted mid-pause
        // rather than postponing its vote. Asserted end-to-end because the
        // VotingLogic-level flag is only half the mechanism; the orchestrator's
        // recordEntrySnapshot guard is the half that actually preserves it.
        enableSetting();
        const tracker = makeTracker({ 101: ['a'] });

        // Pass 1 — inside the pause: blocked, and the baseline must NOT advance.
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: false,
            voteReason: 'voting paused: inside configured pause window',
            targetExposure: 100,
            forcedByNewEntry: false,
            preservesNewEntryTrigger: true,
        });
        const pausedApi = makeApi([withEntries(['a', 'b'])]);
        await runVotingPass('tok', null, deps(pausedApi, { entryTracker: tracker }));

        expect(pausedApi.submitVotes).not.toHaveBeenCalled();
        expect(tracker.set).not.toHaveBeenCalled();

        // Pass 2 — pause over: the still-armed trigger forces the vote, and only
        // now does the baseline advance.
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: true,
            voteReason: 'new entry detected',
            targetExposure: 100,
            forcedByNewEntry: true,
        });
        const resumedApi = makeApi([withEntries(['a', 'b'])]);
        await runVotingPass('tok', null, deps(resumedApi, { entryTracker: tracker }));

        expect(resumedApi.submitVotes).toHaveBeenCalled();
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('preservesNewEntryTrigger without a new entry still records the baseline', async () => {
        // The guard is gated on hasNewEntry: a pause with nothing new to defer
        // must not freeze the baseline forever, or the first entry seen after
        // the pause would look "new" on every later cycle.
        enableSetting();
        const api = makeApi([withEntries(['a'])]);
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: false,
            voteReason: 'voting paused: inside configured pause window',
            targetExposure: 100,
            forcedByNewEntry: false,
            preservesNewEntryTrigger: true,
        });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(tracker.set).toHaveBeenCalledWith('101', ['a']);
    });

    test('disable then re-enable fires exactly one catch-up vote, then goes quiet', async () => {
        const tracker = makeTracker();

        // Pass 1 — enabled, establishes the baseline.
        enableSetting();
        await runVotingPass('tok', null, deps(makeApi([withEntries(['a'])]), { entryTracker: tracker }));
        expect(tracker.store.get('101')).toEqual(['a']);

        // Pass 2 — disabled. Entries change, but nothing is read or written, so the
        // stored snapshot goes stale.
        enableSetting(false);
        tracker.set.mockClear();
        await runVotingPass('tok', null, deps(makeApi([withEntries(['a', 'b'])]), { entryTracker: tracker }));
        expect(tracker.set).not.toHaveBeenCalled();
        expect(tracker.store.get('101')).toEqual(['a']);

        // Pass 3 — re-enabled against the stale baseline: one catch-up fire.
        enableSetting();
        await runVotingPass('tok', null, deps(makeApi([withEntries(['a', 'b'])]), { entryTracker: tracker }));
        expect(lastDecisionOptions()).toEqual({ hasNewEntry: true });

        // Pass 4 — snapshot is current again, so it stays quiet.
        await runVotingPass('tok', null, deps(makeApi([withEntries(['a', 'b'])]), { entryTracker: tracker }));
        expect(lastDecisionOptions()).toEqual({ hasNewEntry: false });
    });

    test('a transient empty entries array does not overwrite a good baseline', async () => {
        // A partial/degraded poll must not poison the snapshot: recording [] would
        // make the unchanged entries look brand new on the very next poll.
        enableSetting();
        const tracker = makeTracker({ 101: ['a', 'b'] });

        await runVotingPass('tok', null, deps(makeApi([withEntries([])]), { entryTracker: tracker }));
        expect(tracker.set).not.toHaveBeenCalled();
        expect(tracker.store.get('101')).toEqual(['a', 'b']);

        // The next poll returns the same entries — nothing new.
        await runVotingPass('tok', null, deps(makeApi([withEntries(['a', 'b'])]), { entryTracker: tracker }));
        expect(lastDecisionOptions()).toEqual({ hasNewEntry: false });
    });

    test('a brand-new challenge with zero entries still records an empty baseline', async () => {
        enableSetting();
        const tracker = makeTracker();

        await runVotingPass('tok', null, deps(makeApi([withEntries([])]), { entryTracker: tracker }));

        expect(tracker.set).toHaveBeenCalledWith('101', []);
    });

    test('cancellation right after a successful forced vote still records', async () => {
        // The vote landed, so the trigger is spent. Bailing without recording would
        // re-force the identical vote on the next pass.
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: true,
            voteReason: 'new entry detected',
            targetExposure: 100,
            forcedByNewEntry: true,
        });
        // false at: per-challenge, pre-vote, pre-submit; then true after submission.
        cancellation.isCancelled
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(false)
            .mockReturnValueOnce(false)
            .mockReturnValue(true);

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        expect(api.submitVotes).toHaveBeenCalled();
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test.each([
        ['blocked', false],
        ['blocked', true],
        ['uncertain', false],
        ['uncertain', true],
    ] as const)(
        '%s submission stops the pass without recording (Stop during submission: %s)',
        async (outcome, stop) => {
            enableSetting();
            const api = makeApi([withEntries(['a', 'b']), makeChallenge({ id: 202 })]);
            const tracker = makeTracker({ 101: ['a'] });
            votingLogic.evaluateVotingDecision.mockReturnValue({
                shouldVote: true,
                voteReason: 'new entry detected',
                targetExposure: 100,
                forcedByNewEntry: true,
            });
            const submitVotes: VotingPassDeps['api']['submitVotes'] = jest.fn(async () => {
                cancellation.isCancelled.mockReturnValue(stop);
                return { outcome };
            });
            const result = await runVotingPass(
                'tok',
                null,
                deps(api, {
                    api: { ...deps(api).api, submitVotes },
                    entryTracker: tracker,
                }),
            );

            expect(result).toMatchObject({ success: false, submissionOutcome: outcome });
            expect(submitVotes).toHaveBeenCalledTimes(1);
            expect(tracker.set).not.toHaveBeenCalled();
            expect(votingLogic.evaluateVotingDecision).toHaveBeenCalledTimes(1);
        },
    );

    test.each([false, true])('confirmed submission records the vote (Stop during submission: %s)', async (stop) => {
        enableSetting();
        const api = makeApi([withEntries(['a', 'b'])]);
        const tracker = makeTracker({ 101: ['a'] });
        votingLogic.evaluateVotingDecision.mockReturnValue({
            shouldVote: true,
            voteReason: 'new entry detected',
            targetExposure: 100,
            forcedByNewEntry: true,
        });
        const submitVotes: VotingPassDeps['api']['submitVotes'] = jest.fn(async () => {
            cancellation.isCancelled.mockReturnValue(stop);
            return { outcome: 'confirmed' as const };
        });
        const result = await runVotingPass(
            'tok',
            null,
            deps(api, {
                api: { ...deps(api).api, submitVotes },
                entryTracker: tracker,
            }),
        );

        expect(result.success).toBe(!stop);
        if (stop) expect(result.message).toBe('Voting cancelled by user');
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('tracks each challenge in a multi-challenge pass independently', async () => {
        enableSetting();
        const first = withEntries(['a']);
        const second = makeChallenge({
            id: 202,
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: { entries: [{ id: 'x' }, { id: 'y' }], exposure: { exposure_factor: 100 } },
            },
        });
        const api = makeApi([first, second]);
        const tracker = makeTracker({ 101: ['a'], 202: ['x'] });

        await runVotingPass('tok', null, deps(api, { entryTracker: tracker }));

        // 101 unchanged, 202 gained an entry — the decisions must not bleed together.
        const options = votingLogic.evaluateVotingDecision.mock.calls.map((c) => c[2]);
        expect(options).toEqual([{ hasNewEntry: false }, { hasNewEntry: true }]);
        expect(tracker.set).toHaveBeenCalledWith('101', ['a']);
        expect(tracker.set).toHaveBeenCalledWith('202', ['x', 'y']);
    });

    test('a single-challenge filtered run tracks only the filtered challenge', async () => {
        enableSetting();
        const first = withEntries(['a', 'b']);
        const second = makeChallenge({
            id: 202,
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: { entries: [{ id: 'x' }], exposure: { exposure_factor: 100 } },
            },
        });
        const tracker = makeTracker({ 101: ['a'], 202: ['x'] });

        await runVotingPass('tok', 101, deps(makeApi([first, second]), { entryTracker: tracker }));

        expect(tracker.set).toHaveBeenCalledTimes(1);
        expect(tracker.set).toHaveBeenCalledWith('101', ['a', 'b']);
    });

    test('a per-challenge override behaves the same as the global default', async () => {
        // The gate reads the EFFECTIVE value, so an override flip must be equivalent.
        const tracker = makeTracker({ 101: ['a'] });
        settings.getEffectiveSetting.mockImplementation((key, challengeId) =>
            key === 'voteOnNewEntry' ? challengeId === '101' : false,
        );

        await runVotingPass('tok', null, deps(makeApi([withEntries(['a', 'b'])]), { entryTracker: tracker }));

        expect(settings.getEffectiveSetting).toHaveBeenCalledWith('voteOnNewEntry', '101');
        expect(lastDecisionOptions()).toEqual({ hasNewEntry: true });
    });
});

describe('failed challenge fetch', () => {
    // makePostRequest resolves null once retries are exhausted (the GuruShots API returning
    // 5xx for a while is the realistic trigger). challenges.ts turns that into an empty list,
    // which must stay distinguishable from "you have no active challenges" — otherwise an outage
    // closes the pass as a success and the scheduler re-arms as if everything were healthy.
    test('reports a failure instead of a successful empty pass', async () => {
        const api = makeApi([]);
        api.getActiveChallenges = jest.fn(async () => ({ challenges: [], fetchFailed: true }));

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(false);
        expect(result.error).toMatch(/could not load active challenges/i);
    });

    test('a genuinely empty account still reports success', async () => {
        const api = makeApi([]);

        const result = await runVotingPass('tok', null, deps(api));

        expect(result).toEqual({ success: true, message: 'No active challenges found', challenges: [] });
    });
});

describe('per-challenge error isolation', () => {
    // A throw inside the per-challenge body must not escape into runVotingPass's single outer
    // catch, which would abandon every remaining challenge in the pass.
    test('a challenge that throws is skipped, and the rest of the pass still runs', async () => {
        const api = makeApi([makeChallenge({ id: 1 }), makeChallenge({ id: 2 })]);
        votingLogic.evaluateVotingDecision
            .mockImplementationOnce(() => {
                throw new Error('malformed challenge payload');
            })
            .mockReturnValue(invalid({ shouldVote: false, voteReason: 'test skip', targetExposure: 100 }));

        const result = await runVotingPass('tok', null, deps(api));

        expect(votingLogic.evaluateVotingDecision).toHaveBeenCalledTimes(2);
        expect(result.success).toBe(true);
    });

    // A phase with bindings or a profile is read through the settings its runner published: with none valid, nothing
    // below the scenario step may run on inherited values — for that challenge alone.
    test('a challenge whose scenario settings are unavailable is skipped with a reason, and the rest of the pass runs', async () => {
        const api = makeApi([makeChallenge({ id: 1 }), makeChallenge({ id: 2 })]);
        settingsMock.scenarioSubjectAvailable.mockImplementation((id) => String(id) !== '1');
        settingsMock.scenarioSubjectReason.mockReturnValue('nothing is published for this phase yet');

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(true);
        // only the second challenge was decided
        expect(votingLogic.evaluateVotingDecision).toHaveBeenCalledTimes(1);
        expect(votingLogic.evaluateVotingDecision.mock.calls[0][0]).toMatchObject({ id: 2 });
        const warnings = jest
            .mocked(logger.withCategory)
            .mock.results.flatMap((r) =>
                jest.mocked(r.value as CategoryLogger).warning.mock.calls.map((call) => String(call[0])),
            );
        expect(warnings).toContain(
            '[Challenge 1: Orchestrated] scenario settings unavailable — skipped this pass (nothing is published for this phase yet)',
        );
        settingsMock.scenarioSubjectAvailable.mockReset().mockReturnValue(true);
    });

    // The cancellation checkpoints inside that body use `return`, which a try/catch does not
    // intercept — but a careless `catch` around them would still have to not swallow it.
    test('cancellation still aborts the whole pass rather than being caught per challenge', async () => {
        const list = [makeChallenge({ id: 1 }), makeChallenge({ id: 2 })];
        const api = makeApi(list);
        cancellation.isCancelled.mockReturnValue(true);

        const result = await runVotingPass('tok', null, deps(api));

        expect(result).toEqual({
            success: false,
            message: 'Voting cancelled by user',
            challenges: list,
        });
        expect(votingLogic.evaluateVotingDecision).not.toHaveBeenCalled();
    });
});

describe('per-challenge clock', () => {
    // `now` must not be captured once before the loop and reused for every challenge's
    // deadline actions and voting decision. A pass can run for minutes (2-5s inter-challenge
    // delay, retries, paginated library walks), so every challenge after the first would be
    // judged against a clock stuck in the past — missing windows that open mid-pass.
    test('re-reads the clock for each challenge instead of freezing it for the pass', async () => {
        const api = makeApi([makeChallenge({ id: 1 }), makeChallenge({ id: 2 })]);
        const base = Date.now();
        let tick = 0;
        const spy = jest.spyOn(Date, 'now').mockImplementation(() => base + tick++ * 60_000);

        await runVotingPass('tok', null, deps(api));

        const observed = votingLogic.evaluateVotingDecision.mock.calls.map((call) => call[1]);
        expect(observed).toHaveLength(2);
        expect(observed[1]).toBeGreaterThan(observed[0]);

        spy.mockRestore();
    });
});

describe('chosen-photos lazy net', () => {
    test('a consume failure is swallowed: the challenge is still fully processed', async () => {
        settingsMock.consumeChosenPhotos.mockImplementationOnce(() => {
            throw new Error('store down');
        });
        const api = makeApi([makeChallenge()]);

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(true);
        expect(settingsMock.consumeChosenPhotos).toHaveBeenCalledWith(101, []);
        expect(votingLogic.evaluateVotingDecision).toHaveBeenCalledTimes(1);
        const warnings = jest
            .mocked(logger.withCategory)
            .mock.results.flatMap((r) =>
                jest.mocked(r.value as CategoryLogger).warning.mock.calls.map((call) => String(call[0])),
            );
        expect(warnings).toEqual(['[Challenge 101: Orchestrated] chosen photos not consumed (Error)']);
    });

    test("a Manual Only challenge's entries are consumed before the skip", async () => {
        settingsMock.getEffectiveSetting.mockImplementation((key) => key === 'manualPhotosOnly');
        const challenge = makeChallenge({ member: { ranking: { entries: [{ id: 'p1' }] } } });
        const api = makeApi([challenge]);

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(true);
        expect(settingsMock.consumeChosenPhotos).toHaveBeenCalledWith(101, ['p1']);
        // The skip held: nothing below the lazy net ran on the challenge.
        expect(votingLogic.evaluateVotingDecision).not.toHaveBeenCalled();
    });
});

describe('marked challenges (challengeIntegrity dataIssues)', () => {
    const markedChallenge = (id: number) => makeChallenge({ id, dataIssues: ['entries'] });

    beforeEach(() => {
        // The Manual Only suite above leaves its switch flipped on (clearAllMocks keeps implementations);
        // these tests need the default, all-off read.
        settingsMock.getEffectiveSetting.mockImplementation(() => false);
    });

    const markedSkipCalls = () =>
        jest
            .mocked(logger.withCategory)
            .mock.results.flatMap((r) => jest.mocked(r.value as CategoryLogger).warningT.mock.calls)
            .filter(([key]) => key === 'm704cb4f5be48');

    test('the pass skips a marked challenge whole with one log line, and processes the rest', async () => {
        const api = makeApi([markedChallenge(1), makeChallenge({ id: 2 })]);

        const result = await runVotingPass('tok', null, deps(api));

        expect(result.success).toBe(true);
        // The skip is the very top of the per-challenge work: not even the chosen-photos net ran on it.
        expect(settingsMock.consumeChosenPhotos).not.toHaveBeenCalledWith(1, expect.anything());
        const decided = votingLogic.evaluateVotingDecision.mock.calls.map(([challenge]) => challenge.id);
        expect(decided).toEqual([2]);
        expect(markedSkipCalls()).toHaveLength(1);
        const [, params, data] = markedSkipCalls()[0];
        expect(params).toEqual(['[Challenge 1: Orchestrated]']);
        expect(data).toEqual({ codes: ['entries'] });
    });

    test('a per-card Run on a marked challenge refuses with challenge-data-incomplete', async () => {
        const list = [markedChallenge(1), makeChallenge({ id: 2 })];
        const api = makeApi(list);

        const result = await runVotingPass('tok', 1, deps(api));

        expect(result).toEqual({ success: false, error: 'challenge-data-incomplete', challenges: list });
        // Nothing ran on it, and the skip is logged all the same.
        expect(settingsMock.consumeChosenPhotos).not.toHaveBeenCalled();
        expect(markedSkipCalls()).toHaveLength(1);
    });

    test('planMissionVotes leaves marked challenges out of the candidates', async () => {
        // An eligible vote-mission candidate: started, open, below 100% exposure.
        const votable = {
            start_time: NOW - 3600,
            member: { ranking: { entries: [], exposure: { exposure_factor: 50 } } },
        };
        const api = makeApi([markedChallenge(1), makeChallenge({ id: 2, ...votable })]);

        await runVotingPass('tok', null, deps(api, { missions: { join: 0, fill: 0, turbo: 0, boost: 0, vote: 5 } }));

        // The quota probe and the pass itself both see the clean challenge only.
        const probed = votingLogic.evaluateVotingDecision.mock.calls.map(([challenge]) => challenge.id);
        expect(probed).toEqual([2, 2]);
    });

    test('a prune-unsafe read makes the pass skip the metadata prune', async () => {
        const api = makeApi([makeChallenge()]);
        // The pass's dep type names only `challenges`; `pruneUnsafe` rides on the real response shape.
        api.getActiveChallenges.mockResolvedValue(invalid({ challenges: [makeChallenge()], pruneUnsafe: true }));
        const cleanup = jest.fn(() => true);

        await runVotingPass('tok', null, deps(api, { cleanupStaleMetadata: cleanup }));

        expect(cleanup).toHaveBeenCalledWith(['101'], true);
    });
});
