/** @jest-environment @happy-dom/jest-environment */
import { createAppManualActions } from '../../src/ts/shells/bookmarklet/appManualActions';
import { preparePagePhotoAction } from '../../src/ts/shells/bookmarklet/pagePhotoActions';
import { prepareBookmarkletTurboGame } from '../../src/ts/shells/bookmarklet/bridge/turbo';
import { readPageActiveChallenges } from '../../src/ts/shells/bookmarklet/pageDiscovery';
import { createPagePass } from '../../src/ts/shells/bookmarklet/run/page';
import type { AppRuntimeContext } from '../../src/ts/shells/bookmarklet/appRuntimeContext';
import { invalid } from '../helpers/invalid';

jest.mock('../../src/ts/shells/bookmarklet/pagePhotoActions', () => ({ preparePagePhotoAction: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/turbo', () => ({ prepareBookmarkletTurboGame: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pageDiscovery', () => ({ readPageActiveChallenges: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/run/page', () => ({ createPagePass: jest.fn() }));

function fixture() {
    const target = { id: 'one', title: 'Synthetic', row: {}, member: { turbo: { mode: 'classic', state: 'FREE' } } };
    const operation = { cycle: null as AbortController | null };
    const dispatch = jest.fn(
        async (request: {
            confirm?: () => Promise<boolean>;
            validate: () => Promise<boolean>;
            execute: () => Promise<string>;
        }) => {
            if ((request.confirm && !(await request.confirm())) || !(await request.validate())) return 'blocked';
            return request.execute();
        },
    );
    const context = invalid<AppRuntimeContext>({
        win: { confirm: () => true },
        doc: document,
        angular: {},
        account: 'synthetic',
        operation,
        findChallenge: jest.fn(() => target),
        isAccountReady: () => true,
        withLease: async (run: (lease: object) => Promise<object>) => run({ dispatch }),
    });
    return { context, operation, dispatch, target, actions: createAppManualActions(context) };
}

afterEach(() => jest.resetAllMocks());

test('photo actions map confirmed, refused and uncertain results', async () => {
    const { actions } = fixture();
    const execute = jest
        .fn()
        .mockResolvedValueOnce('confirmed')
        .mockResolvedValueOnce('refused')
        .mockResolvedValueOnce('uncertain');
    jest.mocked(preparePagePhotoAction).mockReturnValue(invalid(execute));
    expect(await actions.photoAction('boost', 'one', 'image')).toEqual({ success: true });
    expect(await actions.photoAction('turbo', 'one', 'image')).toEqual({ success: false, error: 'Action unavailable' });
    expect(await actions.photoAction('boost', 'one', 'image')).toEqual({
        success: false,
        error: 'Action outcome uncertain',
    });
});

test('photo actions reject empty images and unavailable actions', async () => {
    const { actions } = fixture();
    expect(await actions.photoAction('boost', 'one', '')).toEqual({ success: false, error: 'Action unavailable' });
    expect(await actions.photoAction('boost', 'one', 'image')).toEqual({ success: false, error: 'Action unavailable' });
});

test('turbo stops when the target or game is unavailable', async () => {
    const { actions, context } = fixture();
    expect(await actions.playTurbo('one')).toEqual({ success: false, error: 'Action unavailable' });
    jest.mocked(context.findChallenge).mockReturnValue(null);
    expect(await actions.playTurbo('missing')).toEqual({ success: false, error: 'Action unavailable' });
    expect(prepareBookmarkletTurboGame).toHaveBeenCalledTimes(1);
});

test('manual voting rejects a failed roster and releases its lock', async () => {
    const { actions, operation } = fixture();
    jest.mocked(createPagePass).mockReturnValue(
        invalid({ challenges: async () => ({ challenges: [], fetchFailed: true }) }),
    );
    expect(await actions.voteManually()).toEqual({ success: false, error: 'Action unavailable' });
    expect(operation.cycle).toBeNull();
});

test('manual voting rejects concurrent work and missing challenges', async () => {
    const { actions, operation } = fixture();
    operation.cycle = new AbortController();
    expect(await actions.voteManually()).toEqual({ success: false, error: 'Action unavailable' });
    operation.cycle = null;
    jest.mocked(createPagePass).mockReturnValue(
        invalid({ challenges: async () => ({ challenges: [], fetchFailed: false }) }),
    );
    expect(await actions.voteManually('missing')).toEqual({ success: false, error: 'Action unavailable' });
    expect(operation.cycle).toBeNull();
});

jest.mock('../../src/ts/core/services/manualVote', () => ({
    submitVotesForChallenge: jest.fn(),
    voteAllChallengesManual: jest.fn(),
}));
jest.mock('../../src/ts/core/settings', () => ({ scenarioSubjectAvailable: jest.fn(() => true) }));
jest.mock('../../src/ts/core/voting/ballotSelector', () => ({ selectBallot: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({
    submitPageBallot: jest.fn(),
    pageVerificationOrObstruction: jest.fn(),
}));
jest.mock('../../src/ts/core/strategies/real', () => ({ runTurboGame: jest.fn() }));

import { submitVotesForChallenge, voteAllChallengesManual } from '../../src/ts/core/services/manualVote';
import { selectBallot } from '../../src/ts/core/voting/ballotSelector';
import { submitPageBallot } from '../../src/ts/shells/bookmarklet/pageAdapter';
import { runTurboGame } from '../../src/ts/core/strategies/real';

test('manual voting submits the selected ballot for a challenge', async () => {
    const { actions, target, dispatch } = fixture();
    const pool = { images: [] };
    const snapshot = { exposure: 20, modal: {} };
    jest.mocked(createPagePass).mockReturnValue(
        invalid({
            challenges: async () => ({ challenges: [target], fetchFailed: false }),
            ballot: async () => ({ pool, snapshot, limit: 3 }),
        }),
    );
    jest.mocked(selectBallot).mockReturnValue(invalid({ votedImageIds: ['image'], unusableRatios: 0 }));
    jest.mocked(submitPageBallot).mockResolvedValue('confirmed');
    jest.mocked(submitVotesForChallenge).mockImplementation(async (challenge, strategy) => {
        const images = await strategy.getVoteImages(challenge, '');
        if (images) await strategy.submitVotes(images, '', 100);
        return invalid({ outcome: 'voted' });
    });
    expect(await actions.voteManually('one')).toEqual({ success: true });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(submitPageBallot).toHaveBeenCalledWith(
        document,
        expect.anything(),
        snapshot,
        ['image'],
        expect.any(Function),
        expect.any(AbortSignal),
    );
});

test('manual voting returns aggregate statistics and handles ineligible challenges', async () => {
    const { actions, target } = fixture();
    jest.mocked(createPagePass).mockReturnValue(
        invalid({ challenges: async () => ({ challenges: [target], fetchFailed: false }) }),
    );
    jest.mocked(voteAllChallengesManual).mockResolvedValue({ voted: 1, skipped: 0, total: 1 });
    expect(await actions.voteManually()).toEqual({ success: true, stats: { voted: 1, skipped: 0, total: 1 } });
    jest.mocked(submitVotesForChallenge).mockResolvedValue(invalid({ outcome: 'not-eligible' }));
    expect(await actions.voteManually('one')).toEqual({ success: false, error: 'Action unavailable' });
});

test('manual turbo runs the prepared game and returns its result', async () => {
    const { actions, target } = fixture();
    const options = {};
    jest.mocked(prepareBookmarkletTurboGame).mockReturnValue(invalid(options));
    jest.mocked(runTurboGame).mockResolvedValue(invalid({ won: true }));
    expect(await actions.playTurbo('one')).toEqual({ success: true });
    expect(runTurboGame).toHaveBeenCalledWith(target, '', options);
    expect(readPageActiveChallenges).not.toHaveBeenCalled();
});

test.each([
    ['same challenge won', 'one', 'WON', true],
    ['different challenge won', 'other', 'WON', false],
    ['same challenge still free', 'one', 'FREE', false],
    ['same challenge has no Turbo info', 'one', undefined, false],
])('manual Classic Turbo checks fresh status after a refusal: %s', async (_label, id, state, success) => {
    const { actions, context, dispatch } = fixture();
    jest.mocked(prepareBookmarkletTurboGame).mockReturnValue({});
    jest.mocked(runTurboGame).mockRejectedValue(new Error('Action unavailable'));
    jest.mocked(readPageActiveChallenges).mockResolvedValue(invalid([{ id, member: state && { turbo: { state } } }]));

    expect((await actions.playTurbo('one')).success).toBe(success);
    expect(readPageActiveChallenges).toHaveBeenCalledWith(document, context.angular, context.account);
    expect(runTurboGame).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
});

test.each(['unreadable', 'account changed', 'row replaced'] as const)(
    'manual Classic Turbo does not accept a missing or stale result: %s',
    async (reason) => {
        const { context, target } = fixture();
        let ready = true;
        context.isAccountReady = () => ready;
        jest.mocked(prepareBookmarkletTurboGame).mockReturnValue({});
        jest.mocked(runTurboGame).mockResolvedValue(invalid({ won: false }));
        jest.mocked(readPageActiveChallenges).mockImplementation(async () => {
            if (reason === 'unreadable') return null;
            if (reason === 'account changed') ready = false;
            if (reason === 'row replaced')
                jest.mocked(context.findChallenge).mockReturnValue(invalid({ ...target, row: {} }));
            return invalid([{ id: 'one', member: { turbo: { state: 'WON' } } }]);
        });

        expect((await createAppManualActions(context).playTurbo('one')).success).toBe(false);
    },
);

test('manual Classic Turbo skips a fresh read when the row changes during the game', async () => {
    const { actions, context } = fixture();
    jest.mocked(prepareBookmarkletTurboGame).mockReturnValue({});
    jest.mocked(runTurboGame).mockImplementation(async () => {
        jest.mocked(context.findChallenge).mockReturnValue(null);
        return invalid({ won: false });
    });
    expect((await actions.playTurbo('one')).success).toBe(false);
    expect(readPageActiveChallenges).not.toHaveBeenCalled();
});

test('manual Snap keeps its existing failure behavior', async () => {
    const { actions, target } = fixture();
    target.member.turbo.mode = 'snap';
    jest.mocked(prepareBookmarkletTurboGame).mockReturnValue({});
    jest.mocked(runTurboGame)
        .mockResolvedValueOnce(invalid({ won: false }))
        .mockRejectedValueOnce(new Error('Snap failed'));

    expect((await actions.playTurbo('one')).success).toBe(false);
    await expect(actions.playTurbo('one')).rejects.toThrow('Snap failed');
    expect(readPageActiveChallenges).not.toHaveBeenCalled();
});

import { scenarioSubjectAvailable } from '../../src/ts/core/settings';
import { pageVerificationOrObstruction } from '../../src/ts/shells/bookmarklet/pageAdapter';

test('ballot dispatch passes the obstruction check and respects cancellation', async () => {
    const { actions } = fixture();
    const controller = new AbortController();
    const ballot = invalid<Parameters<typeof actions.dispatchBallot>[1]>({ modal: {} });
    const lease = invalid<Parameters<typeof actions.dispatchBallot>[0]>({
        dispatch: async (request: { validate: () => Promise<boolean>; execute: () => Promise<string> }) => {
            expect(await request.validate()).toBe(true);
            controller.abort();
            expect(await request.validate()).toBe(false);
            return request.execute();
        },
    });
    jest.mocked(submitPageBallot).mockImplementation(
        invalid(async (_doc: Document, _angular: object, _ballot: object, _ids: string[], check: () => boolean) => {
            check();
            return 'confirmed';
        }),
    );
    expect(await actions.dispatchBallot(lease, ballot, ['a'], controller.signal)).toBe('confirmed');
    expect(pageVerificationOrObstruction).toHaveBeenCalled();
});

test('manual vote aborts on an unusable ballot and reports failure for a bulk vote', async () => {
    const { actions, target } = fixture();
    const pool = { images: [] };
    jest.mocked(createPagePass).mockReturnValue(
        invalid({
            challenges: async () => ({ challenges: [target], fetchFailed: false }),
            ballot: async () => ({ pool, snapshot: { exposure: 20 }, limit: 1 }),
        }),
    );
    jest.mocked(selectBallot).mockReturnValue(invalid({ votedImageIds: [], unusableRatios: 1 }));
    jest.mocked(voteAllChallengesManual).mockImplementation(async (challenges, strategy) => {
        const images = await strategy.getVoteImages(challenges[0], '');
        await expect(strategy.submitVotes(images!, '', 100)).rejects.toThrow('Action unavailable');
        expect(await strategy.getVoteImages(challenges[0], '')).toBeNull();
        return { voted: 0, skipped: 1, total: 1 };
    });
    expect(await actions.voteManually()).toEqual({ success: false, error: 'Action unavailable' });
});

test('manual vote blocks unavailable scenario and mismatched ballot pools', async () => {
    const { actions, target } = fixture();
    jest.mocked(createPagePass).mockReturnValue(
        invalid({ challenges: async () => ({ challenges: [target], fetchFailed: false }) }),
    );
    jest.mocked(scenarioSubjectAvailable).mockReturnValue(false);
    jest.mocked(submitVotesForChallenge).mockImplementation(async (challenge, strategy) => {
        expect(await strategy.getVoteImages(challenge, '')).toBeNull();
        await expect(strategy.submitVotes(invalid({ images: [] }), '', 100)).rejects.toThrow('Action unavailable');
        return invalid({ outcome: 'not-eligible' });
    });
    expect(await actions.voteManually('one')).toEqual({ success: false, error: 'Action unavailable' });
});

test('manual turbo rejects a challenge whose row changes after confirmation', async () => {
    const { actions, context, target } = fixture();
    jest.mocked(context.findChallenge)
        .mockReturnValueOnce(invalid(target))
        .mockReturnValueOnce(invalid({ ...target, row: {} }));
    jest.mocked(prepareBookmarkletTurboGame).mockReturnValue(invalid({}));
    expect(await actions.playTurbo('one')).toEqual({ success: false, error: 'Action unavailable' });
});

test('manual vote handles missing lease and rejected confirmation', async () => {
    const { context, target } = fixture();
    context.withLease = async () => null;
    expect(await createAppManualActions(context).voteManually()).toEqual({
        success: false,
        error: 'Action unavailable',
    });
    const second = fixture();
    second.context.win = invalid({ confirm: () => false });
    jest.mocked(createPagePass).mockReturnValue(
        invalid({ challenges: async () => ({ challenges: [target], fetchFailed: false }) }),
    );
    expect(await createAppManualActions(second.context).voteManually()).toEqual({
        success: false,
        error: 'Action unavailable',
    });
});

test('manual vote handles an empty ballot and defaults its target exposure', async () => {
    const { actions, target } = fixture();
    const pool = { images: [] };
    const ballot = jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ pool, snapshot: { exposure: 20 }, limit: 1 });
    jest.mocked(createPagePass).mockReturnValue(
        invalid({ challenges: async () => ({ challenges: [target], fetchFailed: false }), ballot }),
    );
    jest.mocked(selectBallot).mockReturnValue(invalid({ votedImageIds: ['a'], unusableRatios: 0 }));
    jest.mocked(submitPageBallot).mockResolvedValue('confirmed');
    jest.mocked(submitVotesForChallenge).mockImplementation(async (challenge, strategy) => {
        expect(await strategy.getVoteImages(challenge, '')).toBeNull();
        const images = await strategy.getVoteImages(challenge, '');
        await strategy.submitVotes(images!, '');
        return invalid({ outcome: 'voted' });
    });
    expect(await actions.voteManually('one')).toEqual({ success: true });
    expect(selectBallot).toHaveBeenCalledWith([], 20, 100, 1);
});
