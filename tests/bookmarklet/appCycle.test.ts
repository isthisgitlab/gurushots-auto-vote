/** @jest-environment @happy-dom/jest-environment */
import { createAppCycle } from '../../src/ts/shells/bookmarklet/appCycle';
import type { AppRuntimeContext } from '../../src/ts/shells/bookmarklet/appRuntimeContext';
import type { createAppManualActions } from '../../src/ts/shells/bookmarklet/appManualActions';
import { invalid } from '../helpers/invalid';

jest.mock('../../src/ts/shells/bookmarklet/run/pending', () => ({
    createPendingStorage: () => ({ getItem: mockPending }),
}));
jest.mock('../../src/ts/core/voting/cancellation', () => ({ reset: jest.fn(), setCancelled: jest.fn() }));
jest.mock('../../src/ts/core/services/scenarioRunner/lifecycle', () => ({
    createLifecycle: () => ({ installation: mockInstallation, postClose: jest.fn(), operations: {} }),
}));
jest.mock('../../src/ts/core/scenarioStateStore', () => ({ scenarioStateLedger: {} }));
const mockInstallation = jest.fn(async () => {});
const mockPending = jest.fn<string | null, []>(() => null);

function fixture() {
    const operation = { cycle: null as AbortController | null };
    const context = invalid<AppRuntimeContext>({
        win: window,
        operation,
        accountScope: 'synthetic',
        isAccountReady: () => true,
        findChallenge: () => null,
        rewards: {},
        currencyStrategy: {},
        recordLog: jest.fn(),
        withLease: async (run: (lease: object) => Promise<boolean>) => run({}),
    });
    const actions = invalid<ReturnType<typeof createAppManualActions>>({});
    return { operation, context, run: createAppCycle(context, actions) };
}

test('rejects invalid modes and active cycles without acquiring a lease', async () => {
    const { run, operation } = fixture();
    expect(await run('invalid')).toEqual({ success: false, error: 'Action unavailable' });
    operation.cycle = new AbortController();
    expect(await run()).toEqual({ success: false, error: 'Action unavailable' });
    expect(operation.cycle).not.toBeNull();
});

test('armed cycle installs rules and releases the cycle lock', async () => {
    const { run, operation } = fixture();
    expect(await run('armed')).toEqual({ success: true });
    expect(mockInstallation).toHaveBeenCalledWith({ rules: true });
    expect(operation.cycle).toBeNull();
});

test('missing challenge fails and releases the cycle lock', async () => {
    const { run, operation } = fixture();
    expect(await run('armed', 'missing')).toEqual({ success: false, error: 'Action unavailable' });
    expect(operation.cycle).toBeNull();
});

test('releases the cycle lock when the lease throws', async () => {
    const { context, operation } = fixture();
    context.withLease = async () => {
        throw new Error('lease failed');
    };
    const run = createAppCycle(context, invalid({}));
    await expect(run()).rejects.toThrow('lease failed');
    expect(operation.cycle).toBeNull();
});

jest.mock('../../src/ts/core/services/autoClaim', () => ({ runClaimPass: jest.fn() }));
jest.mock('../../src/ts/core/services/missions', () => ({ loadMissionNeeds: jest.fn(async () => ({})) }));
jest.mock('../../src/ts/core/services/joinChallenges', () => ({ runJoinPass: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/join', () => ({ createGuardedPageJoin: jest.fn(async () => ({})) }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/currency', () => ({ guardAutomaticCurrency: jest.fn(() => ({})) }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/library', () => ({ dispatchPageSubmission: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pagePhotoActions', () => ({ preparePagePhotoAction: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/run/page', () => ({ createPagePass: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/run/pass', () => ({ runSharedPass: jest.fn() }));
jest.mock('../../src/ts/core/entryAgeStore', () => ({ entryAgeLedger: {} }));
jest.mock('../../src/ts/core/currencyAutoStore', () => ({ autoSpendLedger: {} }));
jest.mock('../../src/ts/core/swapBackStore', () => ({ swapBackLedger: {} }));

import { runClaimPass } from '../../src/ts/core/services/autoClaim';
import { createPagePass } from '../../src/ts/shells/bookmarklet/run/page';
import { runSharedPass } from '../../src/ts/shells/bookmarklet/run/pass';
import { preparePagePhotoAction } from '../../src/ts/shells/bookmarklet/pagePhotoActions';

function fullFixture() {
    const base = fixture();
    const target = { id: 'one', title: 'Synthetic', row: {} };
    const dispatch = jest.fn(async (request: { execute: () => Promise<string>; validate: () => Promise<boolean> }) =>
        (await request.validate()) ? request.execute() : 'blocked',
    );
    base.context.findChallenge = invalid(() => target);
    base.context.withLease = invalid(async (run: (lease: object) => Promise<boolean>) => run({ dispatch }));
    base.context.rememberRoster = jest.fn(async () => true);
    base.context.rewards = invalid({
        prepareClaim: () => async () => 'confirmed',
        readMissions: jest.fn(),
        readCompletedChallenges: jest.fn(),
    });
    jest.mocked(createPagePass).mockReturnValue(
        invalid({
            challenges: async () => ({ challenges: [target], fetchFailed: false }),
            ballot: async () => ({ snapshot: {}, pool: {}, limit: 1 }),
            release: () => true,
        }),
    );
    return { ...base, target, dispatch };
}

test('cycle runs claims, roster reads and shared photo actions', async () => {
    const { run, target, dispatch, context } = fullFixture();
    jest.mocked(preparePagePhotoAction).mockReturnValue(invalid(async () => 'confirmed'));
    jest.mocked(runClaimPass).mockImplementation(
        invalid(
            async (
                _token: string,
                _time: number,
                claims: { claimChallengeResources: (id: string) => Promise<boolean> },
            ) => {
                expect(await claims.claimChallengeResources('one')).toBe(true);
            },
        ),
    );
    jest.mocked(runSharedPass).mockImplementation(async (page, _signal, submit, actions, options) => {
        expect((await page.challenges()).challenges).toEqual([target]);
        expect(await submit(invalid({}), ['image'])).toBe('confirmed');
        expect(await actions!.applyBoostToEntry('one', 'image', '')).toEqual({ success: true });
        expect(await actions!.applyTurbo('one', 'image', '')).toEqual({ ok: true, raw: { success: true } });
        expect(await options!.currency!.strategy.getVoteImages(invalid(target), '')).toEqual({});
    });
    const actions = invalid<ReturnType<typeof createAppManualActions>>({ dispatchBallot: async () => 'confirmed' });
    const cycle = createAppCycle(context, actions);
    expect(await cycle()).toEqual({ success: true });
    expect(dispatch).toHaveBeenCalledTimes(3);
    expect(context.rememberRoster).toHaveBeenCalledWith('active', ['one']);
    expect(run).toBeDefined();
});

jest.mock('../../src/ts/core/strategies/real', () => ({ runTurboGame: jest.fn() }));
import { runTurboGame } from '../../src/ts/core/strategies/real';
import { dispatchPageSubmission } from '../../src/ts/shells/bookmarklet/bridge/library';

beforeEach(() => {
    mockPending.mockReset().mockReturnValue(null);
    jest.mocked(runClaimPass).mockReset();
    jest.mocked(runSharedPass).mockReset();
});

test('cycle exposes submission, boost, turbo and roster failure callbacks', async () => {
    const { context, target } = fullFixture();
    const actions = invalid<ReturnType<typeof createAppManualActions>>({
        dispatchBallot: async () => 'unavailable',
        turboOptions: () => ({}),
    });
    jest.mocked(preparePagePhotoAction).mockReturnValue(invalid(async () => 'confirmed'));
    jest.mocked(runTurboGame).mockResolvedValue(invalid({ won: true }));
    jest.mocked(dispatchPageSubmission).mockResolvedValue(invalid({ success: true }));
    jest.mocked(runSharedPass).mockImplementation(async (page, _signal, submit, api, options) => {
        expect(await submit(invalid({}), ['a'])).toBe('blocked');
        await api!.submitToChallenge!('one', ['photo'], '');
        expect(dispatchPageSubmission).toHaveBeenCalled();
        expect(await api!.runTurboGame!(invalid(target), '', {})).toEqual({ won: true });
        expect(await options!.currency!.strategy.getVoteImages(invalid(target), '')).toEqual({});
        jest.mocked(context.rememberRoster).mockResolvedValue(false);
        expect(await page.challenges()).toEqual({ challenges: [], fetchFailed: true });
    });
    expect(await createAppCycle(context, actions)('full', 'one')).toEqual({ success: true });
});

test('cycle stops when a photo action is unavailable', async () => {
    const { context } = fullFixture();
    jest.mocked(preparePagePhotoAction).mockReturnValue(invalid(null));
    jest.mocked(runSharedPass).mockImplementation(async (_page, _signal, _submit, api) => {
        await expect(api!.applyTurbo('one', 'image', '')).rejects.toThrow('Action unavailable');
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('cycle aborts when a claim result is uncertain', async () => {
    const { context, dispatch } = fullFixture();
    dispatch.mockResolvedValueOnce('uncertain');
    jest.mocked(runClaimPass).mockImplementation(
        invalid(
            async (_token: string, _time: number, claims: { claimMissionPrize: (id: string) => Promise<string> }) => {
                expect(await claims.claimMissionPrize('mission')).toBe('uncertain');
            },
        ),
    );
    expect(await createAppCycle(context, invalid({}))()).toEqual({ success: false, error: 'Action unavailable' });
    expect(runSharedPass).not.toHaveBeenCalled();
});

test('cycle propagates an unclear library submission and aborts subsequent actions', async () => {
    const { context } = fullFixture();
    jest.mocked(dispatchPageSubmission).mockImplementation(
        invalid(
            async (_deps: object, _lease: object, _id: string, _ids: string[], options: { onUnclear: () => void }) => {
                options.onUnclear();
                return null;
            },
        ),
    );
    jest.mocked(runSharedPass).mockImplementation(async (_page, signal, _submit, api) => {
        await api!.submitToChallenge!('one', ['photo'], '');
        expect(signal.aborted).toBe(true);
        await expect(api!.applyBoostToEntry(null, '', '')).rejects.toThrow('Action unavailable');
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('cycle blocks unavailable turbo and uncertain ballot dispatch', async () => {
    const { context, target } = fullFixture();
    const actions = invalid<ReturnType<typeof createAppManualActions>>({
        dispatchBallot: async () => 'uncertain',
        turboOptions: () => null,
    });
    jest.mocked(runSharedPass).mockImplementation(async (_page, _signal, submit, api) => {
        await expect(api!.runTurboGame!(invalid(target), '', {})).rejects.toThrow('Action unavailable');
        expect(await submit(invalid({}), ['a'])).toBe('uncertain');
    });
    expect(await createAppCycle(context, actions)('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('cycle reports refused claims and completes when the shared pass is clear', async () => {
    const { context } = fullFixture();
    context.rewards.prepareClaim = invalid(() => async () => 'refused');
    jest.mocked(runClaimPass).mockImplementation(
        invalid(
            async (
                _token: string,
                _time: number,
                claims: {
                    claimChallengeResources: (id: string) => Promise<boolean>;
                    getMyCompletedChallenges: (token: string) => Promise<object>;
                },
            ) => {
                expect(await claims.claimChallengeResources('one')).toBe(false);
                await claims.getMyCompletedChallenges('');
            },
        ),
    );
    expect(await createAppCycle(context, invalid({}))()).toEqual({ success: true });
});

jest.mock('../../src/ts/core/strategies/real/applyBoost', () => ({
    applyBoost: jest.fn(
        async (_challenge: object, _token: string, apply: (id: string, image: string) => Promise<object>) =>
            apply('one', 'image'),
    ),
}));
import { createGuardedPageJoin } from '../../src/ts/shells/bookmarklet/bridge/join';
import { guardAutomaticCurrency } from '../../src/ts/shells/bookmarklet/bridge/currency';

test('lost join result cancels the cycle before its shared pass', async () => {
    const { context } = fullFixture();
    jest.mocked(createGuardedPageJoin).mockImplementationOnce(
        invalid(
            async (
                _doc: object,
                _angular: object,
                _account: string,
                _lease: object,
                _ready: () => boolean,
                lost: () => void,
            ) => {
                lost();
                return {};
            },
        ),
    );
    expect(await createAppCycle(context, invalid({}))()).toEqual({ success: false, error: 'Action unavailable' });
    expect(runSharedPass).not.toHaveBeenCalled();
});

test('automatic currency uncertainty aborts the cycle', async () => {
    const { context } = fullFixture();
    jest.mocked(guardAutomaticCurrency).mockImplementationOnce(
        invalid((_strategy: object, _lease: object, _signal: AbortSignal, unclear: () => void) => {
            unclear();
            return {};
        }),
    );
    jest.mocked(runSharedPass).mockImplementationOnce(async (_page, signal) => {
        expect(signal.aborted).toBe(true);
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('a pending marker after turbo aborts the cycle', async () => {
    const { context, target } = fullFixture();
    const actions = invalid<ReturnType<typeof createAppManualActions>>({
        turboOptions: (_target: object, _lease: object, stopped: () => boolean) => {
            expect(stopped()).toBe(true);
            return {};
        },
    });
    jest.mocked(runTurboGame).mockResolvedValueOnce(invalid({ won: true }));
    jest.mocked(runSharedPass).mockImplementationOnce(async (_page, signal, _submit, api) => {
        mockPending.mockReturnValue('pending');
        expect(await api!.runTurboGame!(invalid(target), '', { isCancelled: () => true })).toEqual({ won: true });
        expect(signal.aborted).toBe(true);
    });
    expect(await createAppCycle(context, actions)('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('shared boost delegates to a guarded photo action', async () => {
    const { context, target } = fullFixture();
    jest.mocked(preparePagePhotoAction).mockReturnValue(invalid(async () => 'confirmed'));
    jest.mocked(runSharedPass).mockImplementationOnce(async (_page, _signal, _submit, api) => {
        expect(await api!.applyBoost(invalid(target), '')).toEqual({ success: true });
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({ success: true });
});

test('photo actions abort on an uncertain dispatch', async () => {
    const { context, dispatch } = fullFixture();
    dispatch.mockResolvedValueOnce('uncertain');
    jest.mocked(preparePagePhotoAction).mockReturnValue(invalid(async () => 'confirmed'));
    jest.mocked(runSharedPass).mockImplementationOnce(async (_page, signal, _submit, api) => {
        await expect(api!.applyTurbo('one', 'image', '')).rejects.toThrow('Action unavailable');
        expect(signal.aborted).toBe(true);
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('cycle preserves failed roster reads and missing ballots', async () => {
    const { context, target } = fullFixture();
    jest.mocked(createPagePass).mockReturnValue(
        invalid({
            challenges: async () => ({ challenges: [], fetchFailed: true }),
            ballot: async () => null,
        }),
    );
    jest.mocked(runSharedPass).mockImplementationOnce(async (page, _signal, _submit, _api, options) => {
        expect(await page.challenges()).toEqual({ challenges: [], fetchFailed: true });
        expect(await options!.currency!.strategy.getVoteImages(invalid(target), '')).toBeNull();
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({ success: true });
});

test('cycle refuses an unprepared claim', async () => {
    const { context } = fullFixture();
    context.rewards.prepareClaim = invalid(() => null);
    jest.mocked(runClaimPass).mockImplementationOnce(
        invalid(
            async (_token: string, _time: number, claims: { claimMissionPrize: (id: string) => Promise<boolean> }) => {
                expect(await claims.claimMissionPrize('mission')).toBe(false);
            },
        ),
    );
    expect(await createAppCycle(context, invalid({}))()).toEqual({ success: true });
});

test('submission cancellation follows the cycle abort signal', async () => {
    const { context } = fullFixture();
    jest.mocked(dispatchPageSubmission).mockImplementationOnce(
        invalid(
            async (
                _deps: object,
                _lease: object,
                _id: string,
                _ids: string[],
                options: { cancelled: () => boolean; onUnclear: () => void },
            ) => {
                expect(options.cancelled()).toBe(false);
                options.onUnclear();
                expect(options.cancelled()).toBe(true);
                return null;
            },
        ),
    );
    jest.mocked(runSharedPass).mockImplementationOnce(async (_page, _signal, _submit, api) => {
        await api!.submitToChallenge!('one', ['photo'], '');
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('refused photo adapter result is blocked and aborts the cycle', async () => {
    const { context, dispatch } = fullFixture();
    jest.mocked(preparePagePhotoAction).mockReturnValue(invalid(async () => 'refused'));
    jest.mocked(runSharedPass).mockImplementationOnce(async (_page, _signal, _submit, api) => {
        await expect(api!.applyTurbo('one', 'image', '')).rejects.toThrow('Action unavailable');
    });
    expect(await createAppCycle(context, invalid({}))('full', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
    expect(dispatch).toHaveBeenCalledTimes(1);
});
