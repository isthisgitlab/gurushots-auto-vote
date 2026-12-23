import { createPageJoinDeps } from '../../../src/ts/shells/bookmarklet/pageJoinStrategy';
import { readPageDiscovery } from '../../../src/ts/shells/bookmarklet/pageDiscovery';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

jest.mock('../../../src/ts/shells/bookmarklet/pageDiscovery', () => ({
    __esModule: true,
    readPageDiscovery: jest.fn(),
}));

function fixture() {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const coinsUnlock = jest.fn(async () => ({ success: true }));
    const submitToChallenge = jest.fn(async (): Promise<unknown> => ({ success: true }));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) =>
                    name === 'MemberService'
                        ? { getCurrentMember: () => member }
                        : name === 'NgChallengesService'
                          ? { coinsUnlock }
                          : { submitToChallenge },
            }),
        }),
    };
    const challenge = {
        id: 'challenge',
        title: 'Title',
        type: 'flash',
        start_time: 1,
        close_time: 2,
        entries: 1,
        players: 2,
        join_coins: 5,
        member: { submit_state: 'join_unlock' },
    };
    jest.mocked(readPageDiscovery).mockResolvedValue([challenge]);
    const onUnclear = jest.fn();
    const deps = createPageJoinDeps({
        doc: document,
        angular,
        accountId: 'account',
        joinStateStore: { readRaw: () => null, writeRaw: () => {} },
        onUnclear,
    });
    return { deps, challenge, coinsUnlock, submitToChallenge, onUnclear, member, angular };
}

test('requires a current price matching the shared join read before a paid unlock', async () => {
    const f = fixture();
    await f.deps.getMemberChallenges('account', 'open');
    f.challenge.join_coins = 6;
    await expect(f.deps.coinsUnlock('challenge', 'account')).resolves.toMatchObject({ ok: false });
    expect(f.coinsUnlock).not.toHaveBeenCalled();
});

test('submits once through the site and reports an unclear response', async () => {
    const f = fixture();
    f.submitToChallenge.mockRejectedValueOnce(new Error('unanswered'));
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toMatchObject({
        ok: false,
        unclear: true,
    });
    expect(f.submitToChallenge).toHaveBeenCalledWith(['photo'], 'challenge', 'flash');
    expect(f.onUnclear).toHaveBeenCalledTimes(1);
});

test('uses the verified site unlock method after a matching price read', async () => {
    const f = fixture();
    await f.deps.getMemberChallenges('account', 'open');
    await expect(f.deps.coinsUnlock('challenge', 'account')).resolves.toMatchObject({ ok: true });
    expect(f.coinsUnlock).toHaveBeenCalledWith('challenge', 'JOIN_CHALLENGE');
    expect(f.onUnclear).not.toHaveBeenCalled();
});

test.each([{ ids: [] }, { ids: ['photo', 'photo'] }, { ids: [''] }])(
    'rejects invalid photo selections $ids',
    async ({ ids }) => {
        const f = fixture();
        await expect(f.deps.submitToChallenge('challenge', ids, 'account')).resolves.toEqual({ ok: false, raw: null });
        expect(f.submitToChallenge).not.toHaveBeenCalled();
    },
);

test('rejects unlock without a prior price read', async () => {
    const f = fixture();
    await expect(f.deps.coinsUnlock('challenge', 'account')).resolves.toEqual({ ok: false, raw: null });
    expect(f.coinsUnlock).not.toHaveBeenCalled();
});

test('fails closed when discovery lacks join state', async () => {
    const f = fixture();
    jest.mocked(readPageDiscovery).mockResolvedValueOnce([{ ...f.challenge, member: undefined }]);
    await expect(f.deps.getMemberChallenges('account', 'open')).resolves.toBeNull();
});

test('reports malformed site responses as unclear', async () => {
    const f = fixture();
    f.submitToChallenge.mockResolvedValueOnce({ success: undefined });
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({
        ok: false,
        raw: null,
        unclear: true,
    });
    expect(f.onUnclear).toHaveBeenCalledTimes(1);
});

test('blocks actions when account, challenge, or page is unavailable', async () => {
    const f = fixture();
    f.member.id = 'other';
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({
        ok: false,
        raw: null,
    });
    f.member.id = 'account';
    document.body.innerHTML = '';
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({
        ok: false,
        raw: null,
    });
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    await expect(f.deps.submitToChallenge('missing', ['photo'], 'account')).resolves.toEqual({ ok: false, raw: null });
    expect(f.submitToChallenge).not.toHaveBeenCalled();
});

test('blocks when the site mutation service is missing', async () => {
    const f = fixture();
    await f.deps.getMemberChallenges('account');
    f.angular.element = () => ({
        controller: () => null,
        injector: () => ({
            get: (name) => (name === 'MemberService' ? { getCurrentMember: () => f.member } : null),
        }),
    });
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({
        ok: false,
        raw: null,
    });
    await expect(f.deps.coinsUnlock('challenge', 'account')).resolves.toEqual({ ok: false, raw: null });
});

test('blocks when discovery throws before a spend', async () => {
    const f = fixture();
    jest.mocked(readPageDiscovery).mockRejectedValueOnce(new Error('unavailable'));
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({
        ok: false,
        raw: null,
    });
    expect(f.submitToChallenge).not.toHaveBeenCalled();
});

test('passes upcoming discovery through unchanged', async () => {
    const f = fixture();
    await expect(f.deps.getMemberChallenges('account', 'upcoming')).resolves.toEqual([f.challenge]);
    expect(readPageDiscovery).toHaveBeenCalledWith(document, f.angular, 'account', 'upcoming');
});

test('returns an empty suggestion list and null bankroll when page services are unavailable', async () => {
    const f = fixture();
    if (!f.deps.getSuggestedPhotoIds) throw new Error('Missing suggestions');
    await expect(f.deps.getSuggestedPhotoIds('account', 'challenge')).resolves.toEqual([]);
    await expect(f.deps.getBankroll('account')).resolves.toBeNull();
});

test('blocks when a ballot supplies the account but the challenge page is absent', async () => {
    const f = fixture();
    document.body.innerHTML = '<modal-vote></modal-vote>';
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({
        ok: false,
        raw: null,
    });
    expect(f.submitToChallenge).not.toHaveBeenCalled();
});

test('blocks when the account changes while resolving the submit service', async () => {
    const f = fixture();
    f.angular.element = () => ({
        controller: () => null,
        injector: () => ({
            get: (name) => {
                if (name === 'MemberService') return { getCurrentMember: () => f.member };
                f.member.id = 'other';
                return { submitToChallenge: f.submitToChallenge };
            },
        }),
    });
    await expect(f.deps.submitToChallenge('challenge', ['photo'], 'account')).resolves.toEqual({
        ok: false,
        raw: null,
    });
    expect(f.submitToChallenge).not.toHaveBeenCalled();
});
