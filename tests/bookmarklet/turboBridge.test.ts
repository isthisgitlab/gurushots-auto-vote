/** @jest-environment @happy-dom/jest-environment */
jest.mock('../../src/ts/shells/bookmarklet/pageClassicTurbo', () => ({ preparePageClassicTurbo: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pageSnapTurbo', () => ({ preparePageSnapTurbo: jest.fn() }));

import { prepareBookmarkletTurboGame } from '../../src/ts/shells/bookmarklet/bridge/turbo';
import { preparePageClassicTurbo } from '../../src/ts/shells/bookmarklet/pageClassicTurbo';
import { preparePageSnapTurbo } from '../../src/ts/shells/bookmarklet/pageSnapTurbo';
import type { SiteAngular, PageChallenge } from '../../src/ts/shells/bookmarklet/pageAdapter';
import type { MutationLease, MutationRequest, DispatchOutcome } from '../../src/ts/shells/bookmarklet/run/dispatcher';
import { invalid } from '../helpers/invalid';

function fixture(mode: string, snapAvailable = true) {
    let cancelled = false;
    let outcome: DispatchOutcome | null = null;
    const actions: string[] = [];
    const lease: MutationLease = {
        ownsAccount: () => true,
        dispatch: async <T>(request: MutationRequest<T>): Promise<DispatchOutcome> => {
            actions.push(request.action);
            if (!(await request.validate('account', request.target))) return 'blocked';
            if (outcome) return outcome;
            return request.execute(request.target);
        },
    };
    const target = invalid<PageChallenge>({ member: { turbo: { mode } } });
    const options = () =>
        prepareBookmarkletTurboGame({
            doc: document,
            angular: invalid<SiteAngular>({}),
            account: 'account',
            target,
            lease,
            isCancelled: () => cancelled,
            snapAvailable,
        });
    return {
        options,
        actions,
        cancel: () => {
            cancelled = true;
        },
        setOutcome: (value: DispatchOutcome) => {
            outcome = value;
        },
    };
}

beforeEach(() => jest.resetAllMocks());

test('requires a supported mode and an available transport', () => {
    expect(fixture('other').options()).toBeNull();
    expect(fixture('snap', false).options()).toBeNull();
    jest.mocked(preparePageClassicTurbo).mockReturnValue(null);
    expect(fixture('classic').options()).toBeNull();
    jest.mocked(preparePageSnapTurbo).mockReturnValue(null);
    expect(fixture('snap').options()).toBeNull();
});

test('guards classic reads and dispatches selections', async () => {
    const classic = invalid<NonNullable<ReturnType<typeof preparePageClassicTurbo>>>({
        getChallengeTurbo: jest.fn(async () => ({ battles: [] })),
        submitTurboSelection: jest.fn(async () => ({ ok: true })),
    });
    jest.mocked(preparePageClassicTurbo).mockReturnValue(classic);
    const f = fixture('classic');
    const transport = f.options()?.classicTransport;
    expect(await transport?.getChallengeTurbo('challenge', '')).toEqual({ battles: [] });
    expect(await transport?.submitTurboSelection('challenge', 'photo', '')).toEqual({ ok: true });
    expect(f.actions).toEqual(['classic-turbo']);
    f.setOutcome('unavailable');
    await expect(transport?.submitTurboSelection('challenge', 'photo', '')).rejects.toThrow('Action unavailable');
    f.cancel();
    await expect(transport?.getChallengeTurbo('challenge', '')).rejects.toThrow('Action unavailable');
    await expect(transport?.submitTurboSelection('challenge', 'photo', '')).rejects.toThrow('Action unavailable');
});

test('preserves uncertain Snap answers and dispatches each action', async () => {
    const snap = invalid<NonNullable<ReturnType<typeof preparePageSnapTurbo>>>({
        startTurboSession: jest.fn(async () => ({ kind: 'snap' })),
        submitSnapVote: jest.fn(async () => ({ unclear: true })),
        submitSnapScore: jest.fn(async () => ({ unclear: true })),
        submitSnapRound: jest.fn(async () => ({ unclear: true })),
    });
    jest.mocked(preparePageSnapTurbo).mockReturnValue(snap);
    const f = fixture('snap');
    const options = f.options();
    const transport = options?.transport;
    expect(await transport?.startTurboSession('challenge', '')).toEqual({ kind: 'snap' });
    expect(await transport?.submitSnapVote('session', 'photo', 'yes', '')).toEqual({ unclear: true });
    expect(await transport?.submitSnapScore('session', 'photo', 3, '')).toEqual({ unclear: true });
    const answer = { kind: 'pair', pairId: 'pair', winnerImageId: 'photo', decisionMs: 1 } as const;
    expect(await transport?.submitSnapRound('session', answer, '')).toEqual({ unclear: true });
    expect(snap.submitSnapRound).toHaveBeenCalledWith('session', answer, '');
    expect(f.actions).toEqual(['start-snap', 'snap-vote', 'snap-score', 'snap-round']);
    expect(options?.isCancelled?.()).toBe(false);
    f.setOutcome('uncertain');
    await expect(transport?.submitSnapVote('session', 'photo', 'yes', '')).rejects.toThrow('Action unavailable');
});
