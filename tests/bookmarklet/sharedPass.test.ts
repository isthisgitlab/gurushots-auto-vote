import { runSharedPass } from '../../src/ts/shells/bookmarklet/run/pass';
import * as cancellation from '../../src/ts/core/voting/cancellation';
import type { VotingPassDeps } from '../../src/ts/core/types/votingPass';
import type { Challenge } from '../../src/ts/core/types/gurushots';

jest.mock('../../src/ts/core/services/votingOrchestrator', () => ({
    runVotingPass: jest.fn(),
}));

test('a failed ballot read cancels the shared pass before another action', async () => {
    const pass =
        require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
    const run = jest.mocked(pass.runVotingPass);
    run.mockImplementation(async (_token, _filter, deps: VotingPassDeps) => {
        const challenge: Challenge = {
            id: 'fixture',
            title: 'Fixture',
            start_time: 1,
            close_time: 2,
            entries: 1,
            players: 1,
        };
        expect(await deps.api.getVoteImages(challenge, '')).toBeNull();
        expect(cancellation.isCancelled()).toBe(true);
        return { success: false };
    });
    const submit = jest.fn();
    const result = await runSharedPass(
        { challenges: async () => ({ challenges: [] }), ballot: async () => null },
        new AbortController().signal,
        submit,
    );
    expect(result).toBe('unavailable');
    expect(submit).not.toHaveBeenCalled();
});

test.each(['confirmed', 'blocked', 'uncertain'] as const)(
    'uses the shared selector and stops after %s',
    async (outcome) => {
        const pass =
            require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
        const challenge: Challenge = {
            id: 'fixture',
            title: 'Fixture',
            start_time: 1,
            close_time: 2,
            entries: 1,
            players: 1,
        };
        const pool = {
            challenge: { id: 'fixture', title: 'Fixture' },
            voting: { exposure: { exposure_factor: 0 } },
            images: [
                { id: 'a', ratio: 10 },
                { id: 'a', ratio: 10 },
                { id: 'b', ratio: 10 },
            ],
        };
        jest.mocked(pass.runVotingPass).mockImplementation(async (_token, _filter, deps) => {
            const read = await deps.api.getVoteImages(challenge, '');
            expect(read).not.toBeNull();
            if (!read) return { success: false };
            expect(await deps.api.submitVotes(read, '', 100)).toEqual({ outcome });
            expect(cancellation.isCancelled()).toBe(outcome !== 'confirmed');
            return outcome === 'confirmed' ? { success: true } : { success: false, submissionOutcome: outcome };
        });
        const submit = jest.fn(async (_snapshot: string, _ids: string[]) => outcome);
        const result = await runSharedPass(
            {
                challenges: async () => ({ challenges: [challenge] }),
                ballot: async () => ({ snapshot: 'fixture', pool, limit: 1 }),
            },
            new AbortController().signal,
            submit,
        );
        expect(submit).toHaveBeenCalledTimes(1);
        expect(submit.mock.calls[0][1]).toHaveLength(1);
        expect(result).toBe(outcome === 'blocked' ? 'blocked' : undefined);
    },
);

test.each(['missing pool', 'wrong pool', 'invalid cap', 'empty selection', 'invalid ratio'] as const)(
    'does not dispatch on %s',
    async (scenario) => {
        const pass =
            require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
        const challenge: Challenge = {
            id: 'fixture',
            title: 'Fixture',
            start_time: 1,
            close_time: 2,
            entries: 1,
            players: 1,
        };
        const pool = {
            challenge: { id: 'fixture', title: 'Fixture' },
            voting: { exposure: { exposure_factor: 0 } },
            images: [{ id: 'a', ratio: scenario === 'invalid ratio' ? NaN : 10 }],
        };
        jest.mocked(pass.runVotingPass).mockImplementation(async (_token, _filter, deps) => {
            const read = scenario === 'missing pool' ? null : await deps.api.getVoteImages(challenge, '');
            const submitted = scenario === 'wrong pool' ? { ...pool } : (read ?? pool);
            expect(await deps.api.submitVotes(submitted, '', scenario === 'empty selection' ? 0 : 100)).toEqual({
                outcome: 'blocked',
            });
            return { success: false, submissionOutcome: 'blocked' };
        });
        const submit = jest.fn();
        expect(
            await runSharedPass(
                {
                    challenges: async () => ({ challenges: [challenge] }),
                    ballot: async () => ({ snapshot: 'fixture', pool, limit: scenario === 'invalid cap' ? 0 : 1 }),
                },
                new AbortController().signal,
                submit,
            ),
        ).toBe('blocked');
        expect(submit).not.toHaveBeenCalled();
    },
);

test('denies automatic actions and cancels subsequent work', async () => {
    const pass =
        require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
    jest.mocked(pass.runVotingPass).mockImplementation(async (_token, _filter, deps) => {
        const challenge: Challenge = {
            id: 'fixture',
            title: 'Fixture',
            start_time: 1,
            close_time: 2,
            entries: 1,
            players: 1,
        };
        await expect(deps.api.applyBoost(challenge, '')).rejects.toThrow('Action unavailable');
        expect(cancellation.isCancelled()).toBe(true);
        return { success: false };
    });
    expect(
        await runSharedPass(
            { challenges: async () => ({ challenges: [] }), ballot: async () => null },
            new AbortController().signal,
            jest.fn(),
        ),
    ).toBe('unavailable');
});

test('passes scheduled photo actions through the injected adapters', async () => {
    const pass =
        require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
    const applyBoost = jest.fn(async () => ({ success: true }));
    const applyBoostToEntry = jest.fn(async () => ({ success: true }));
    const applyTurbo = jest.fn(async () => ({ ok: true, raw: { success: true } }));
    jest.mocked(pass.runVotingPass).mockImplementation(async (_token, _filter, deps) => {
        await deps.api.applyBoostToEntry('challenge', 'photo', '');
        await deps.api.applyTurbo('challenge', 'photo', '');
        return { success: true };
    });
    await runSharedPass(
        { challenges: async () => ({ challenges: [] }), ballot: async () => null },
        new AbortController().signal,
        jest.fn(),
        { applyBoost, applyBoostToEntry, applyTurbo },
    );
    expect(applyBoostToEntry).toHaveBeenCalledWith('challenge', 'photo', '');
    expect(applyTurbo).toHaveBeenCalledWith('challenge', 'photo', '');
});

test('turns a thrown ballot read into an unavailable pass', async () => {
    const pass =
        require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
    jest.mocked(pass.runVotingPass).mockImplementation(async (_token, _filter, deps) => {
        const challenge: Challenge = {
            id: 'fixture',
            title: 'Fixture',
            start_time: 1,
            close_time: 2,
            entries: 1,
            players: 1,
        };
        expect(await deps.api.getVoteImages(challenge, '')).toBeNull();
        return { success: false };
    });
    expect(
        await runSharedPass(
            {
                challenges: async () => ({ challenges: [] }),
                ballot: async () => {
                    throw new Error('unreadable');
                },
            },
            new AbortController().signal,
            jest.fn(),
        ),
    ).toBe('unavailable');
});

test('delegates challenge reads and applies the narrower vote cap', async () => {
    const pass =
        require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
    const challenge: Challenge = {
        id: 'fixture',
        title: 'Fixture',
        start_time: 1,
        close_time: 2,
        entries: 1,
        players: 1,
    };
    const pool = {
        challenge: { id: 'fixture', title: 'Fixture' },
        voting: { exposure: { exposure_factor: 0 } },
        images: [
            { id: 'a', ratio: 10 },
            { id: 'b', ratio: 10 },
        ],
    };
    const submit = jest.fn(async (_snapshot: string, _ids: string[]) => 'confirmed' as const);
    jest.mocked(pass.runVotingPass).mockImplementation(async (_token, _filter, deps) => {
        expect(deps.interChallengeDelay()).toBe(0);
        expect(await deps.api.getActiveChallenges('')).toEqual({ challenges: [challenge] });
        const read = await deps.api.getVoteImages(challenge, '');
        if (!read) return { success: false };
        expect(await deps.api.submitVotes(read, '', undefined, 1)).toEqual({ outcome: 'confirmed' });
        return { success: true };
    });
    await runSharedPass(
        {
            challenges: async () => ({ challenges: [challenge] }),
            ballot: async () => ({ snapshot: 'fixture', pool, limit: 2 }),
        },
        new AbortController().signal,
        submit,
    );
    expect(submit.mock.calls[0][1]).toHaveLength(1);
});

test('an already-aborted signal fences submission', async () => {
    const pass =
        require('../../src/ts/core/services/votingOrchestrator') as typeof import('../../src/ts/core/services/votingOrchestrator');
    const abort = new AbortController();
    abort.abort();
    jest.mocked(pass.runVotingPass).mockImplementation(async () => {
        expect(cancellation.isCancelled()).toBe(true);
        return { success: false };
    });
    expect(
        await runSharedPass(
            { challenges: async () => ({ challenges: [] }), ballot: async () => null },
            abort.signal,
            jest.fn(),
        ),
    ).toBeUndefined();
});
