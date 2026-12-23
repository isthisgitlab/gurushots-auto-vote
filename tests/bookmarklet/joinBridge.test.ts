/** @jest-environment @happy-dom/jest-environment */
import { createGuardedPageJoin } from '../../src/ts/shells/bookmarklet/bridge/join';
import { createPageJoinDeps } from '../../src/ts/shells/bookmarklet/pageJoinStrategy';
import { listPageChallenges } from '../../src/ts/shells/bookmarklet/pageAdapter';
import type { ActionResult } from '../../src/ts/core/types/gurushots';
import type { JoinDeps } from '../../src/ts/core/services/joinChallenges';
import type { MutationLease } from '../../src/ts/shells/bookmarklet/run/dispatcher';
import type { SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';

jest.mock('../../src/ts/shells/bookmarklet/pageJoinStrategy', () => ({
    __esModule: true,
    createPageJoinDeps: jest.fn(),
}));
jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({ __esModule: true, listPageChallenges: jest.fn() }));
jest.mock('../../src/ts/core/joinStateStore', () => ({
    __esModule: true,
    joinStateStore: {},
    refreshJoinStateAsync: jest.fn(),
}));

const angular = {} as SiteAngular;
const item = { id: 'challenge', title: 'Title', start_time: 1, close_time: 2, entries: 1, players: 2 };

function fixture() {
    const site = {
        getMemberChallenges: jest.fn(async () => [item]),
        getBankroll: jest.fn(async () => null),
        getEligiblePhotos: jest.fn(async () => []),
        coinsUnlock: jest.fn(async (): Promise<ActionResult> => ({ ok: true, raw: { success: true } })),
        submitToChallenge: jest.fn(async () => ({ ok: false, raw: null })),
    };
    jest.mocked(createPageJoinDeps).mockReturnValue(site as JoinDeps);
    const unclear = jest.fn();
    const ready = jest.fn(() => true);
    const lease: MutationLease = {
        ownsAccount: () => true,
        dispatch: async (request) => request.execute(request.target),
    };
    return { site, unclear, ready, lease };
}

test('remembers member scope and lists active challenges while ready', async () => {
    const f = fixture();
    const remember = jest.fn(async () => true);
    jest.mocked(listPageChallenges).mockReturnValue([]);
    const deps = await createGuardedPageJoin(document, angular, 'account', f.lease, f.ready, f.unclear, remember);
    await expect(deps.getMemberChallenges('account')).resolves.toEqual([item]);
    expect(remember).toHaveBeenCalledWith('open', ['challenge']);
    if (!deps.getActiveChallenges) throw new Error('Missing active challenge reader');
    await expect(deps.getActiveChallenges('account')).resolves.toEqual({ challenges: [], pruneUnsafe: true });
    f.ready.mockReturnValue(false);
    await expect(deps.getMemberChallenges('account')).resolves.toBeNull();
    await expect(deps.getActiveChallenges('account')).resolves.toEqual({ challenges: [], fetchFailed: true });
});

test('rejects a scope that could not be remembered', async () => {
    const f = fixture();
    const deps = await createGuardedPageJoin(
        document,
        angular,
        'account',
        f.lease,
        f.ready,
        f.unclear,
        async () => false,
    );
    await expect(deps.getMemberChallenges('account', 'upcoming')).resolves.toBeNull();
});

test('dispatches unlock and submit through the lease', async () => {
    const f = fixture();
    const deps = await createGuardedPageJoin(document, angular, 'account', f.lease, f.ready, f.unclear);
    await expect(deps.coinsUnlock('challenge', 'account')).resolves.toEqual({ ok: true, raw: { success: true } });
    await expect(deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({ ok: false, raw: null });
    expect(f.site.coinsUnlock).toHaveBeenCalledTimes(1);
    expect(f.site.submitToChallenge).toHaveBeenCalledTimes(1);
});

test.each(['uncertain', 'unavailable'] as const)('reports a %s dispatch as unclear', async (outcome) => {
    const f = fixture();
    f.lease.dispatch = async () => outcome;
    const deps = await createGuardedPageJoin(document, angular, 'account', f.lease, f.ready, f.unclear);
    await expect(deps.coinsUnlock('challenge', 'account')).resolves.toEqual({ ok: false, raw: null, unclear: true });
    expect(f.unclear).toHaveBeenCalledTimes(1);
    expect(f.site.coinsUnlock).not.toHaveBeenCalled();
});

test('validates account readiness and reports an unclear site result', async () => {
    const f = fixture();
    f.site.coinsUnlock.mockResolvedValueOnce({ ok: false, raw: null, unclear: true });
    f.lease.dispatch = async (request) => {
        expect(await request.validate('account', request.target)).toBe(true);
        return request.execute(request.target);
    };
    const deps = await createGuardedPageJoin(document, angular, 'account', f.lease, f.ready, f.unclear);
    await expect(deps.coinsUnlock('challenge', 'account')).resolves.toEqual({ ok: false, raw: null, unclear: true });
    expect(f.unclear).toHaveBeenCalledTimes(1);
});

test('returns a blocked result when the lease does not execute', async () => {
    const f = fixture();
    f.lease.dispatch = async () => 'blocked';
    const deps = await createGuardedPageJoin(document, angular, 'account', f.lease, f.ready, f.unclear);
    await expect(deps.coinsUnlock('challenge', 'account')).resolves.toEqual({ ok: false, raw: null });
    expect(f.site.coinsUnlock).not.toHaveBeenCalled();
});
