import { listPageChallenges } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import { preparePagePhotoAction } from '../../../src/ts/shells/bookmarklet/pagePhotoActions';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

function fixture() {
    document.body.innerHTML = '<ng1-challenges-joined><challenges-item></challenges-item></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const photo = { id: 'photo' };
    const challenge = {
        id: 'challenge',
        title: 'Title',
        type: 'flash',
        start_time: new Date(1000),
        close_time: new Date(2000),
        entries: 1,
        players: 2,
        member: { ranking: { exposure: { exposure_factor: 50 }, entries: [photo] } },
    };
    const controller = { challenge };
    const boostPhoto = jest.fn<Promise<object | boolean>, [object, object]>().mockResolvedValue({ success: true });
    const setChallengeTurbo = jest
        .fn<Promise<object | boolean>, [string, string]>()
        .mockResolvedValue({ success: true });
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({
                get: (name) => {
                    if (name === 'MemberService') return { getCurrentMember: () => member };
                    if (name === 'challengeService') return { boostPhoto };
                    if (name === 'NgChallengesService') return { setChallengeTurbo };
                    return null;
                },
            }),
        }),
    };
    const target = listPageChallenges(document, angular, 'account')?.[0];
    if (!target) throw new Error('Missing fixture challenge');
    return { angular, target, member, photo, challenge, boostPhoto, setChallengeTurbo };
}

test.each(['boost', 'turbo'] as const)('calls the site %s service for the exact target', async (action) => {
    const f = fixture();
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', action);
    expect(await run?.()).toBe('confirmed');
    if (action === 'boost') expect(f.boostPhoto).toHaveBeenCalledWith(f.photo, f.challenge);
    else expect(f.setChallengeTurbo).toHaveBeenCalledWith('challenge', 'photo');
    expect(await run?.()).toBe('blocked');
});

test.each([{ success: false }, false, {}, { success: true }])('classifies a site response', async (response) => {
    const f = fixture();
    f.boostPhoto.mockResolvedValue(response);
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost');
    const expected =
        typeof response === 'object' && 'success' in response
            ? response.success
                ? 'confirmed'
                : 'refused'
            : 'uncertain';
    expect(await run?.()).toBe(expected);
});

test('blocks a changed account or target before dispatch', async () => {
    const f = fixture();
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'turbo');
    f.member.id = 'other';
    expect(await run?.()).toBe('blocked');
    expect(f.setChallengeTurbo).not.toHaveBeenCalled();
    f.member.id = 'account';
    f.photo.id = 'other';
    expect(await run?.()).toBe('blocked');
    expect(f.setChallengeTurbo).not.toHaveBeenCalled();
});

test('rejects duplicate photos and a replaced challenge', async () => {
    const f = fixture();
    f.challenge.member.ranking.entries.push({ id: 'photo' });
    expect(preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost')).toBeNull();
    f.challenge.member.ranking.entries.pop();
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost');
    f.target.controller.challenge = { ...f.challenge };
    expect(await run?.()).toBe('blocked');
    expect(f.boostPhoto).not.toHaveBeenCalled();
});

test('keeps an exception or an account change during the call uncertain', async () => {
    const f = fixture();
    f.setChallengeTurbo.mockImplementation(async () => {
        f.member.id = 'other';
        return { success: true };
    });
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'turbo');
    expect(await run?.()).toBe('uncertain');
    const next = fixture();
    next.boostPhoto.mockRejectedValue(new Error('interrupted'));
    expect(await preparePagePhotoAction(document, next.angular, 'account', next.target, 'photo', 'boost')?.()).toBe(
        'uncertain',
    );
});

test('rejects missing identifiers and stale photo collections', async () => {
    const f = fixture();
    expect(preparePagePhotoAction(document, f.angular, '', f.target, 'photo', 'boost')).toBeNull();
    expect(preparePagePhotoAction(document, f.angular, 'account', f.target, '', 'boost')).toBeNull();
    expect(preparePagePhotoAction(document, f.angular, 'account', f.target, 'missing', 'boost')).toBeNull();
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost');
    f.challenge.member.ranking.entries = [{ id: 'photo' }];
    expect(await run?.()).toBe('blocked');
    expect(f.boostPhoto).not.toHaveBeenCalled();
});

test.each(['boost', 'turbo'] as const)('blocks a missing %s service', async (action) => {
    const f = fixture();
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', action);
    const original = f.angular.element;
    f.angular.element = (element) => ({
        ...original(element),
        injector: () => ({ get: (name) => (name === 'MemberService' ? { getCurrentMember: () => f.member } : null) }),
    });
    expect(await run?.()).toBe('blocked');
});

test('rejects malformed rankings and entries before preparing an action', () => {
    const f = fixture();
    Object.defineProperty(f.challenge.member, 'ranking', { value: null, configurable: true });
    expect(preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost')).toBeNull();
    Object.defineProperty(f.challenge.member, 'ranking', { value: { entries: null }, configurable: true });
    expect(preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost')).toBeNull();
});

test('blocks when the service lookup throws or the account changes during lookup', async () => {
    const f = fixture();
    const run = preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost');
    const original = f.angular.element;
    f.angular.element = (element) => ({
        ...original(element),
        injector: () => ({
            get: (name) => {
                if (name === 'MemberService') return { getCurrentMember: () => f.member };
                throw new Error('offline');
            },
        }),
    });
    expect(await run?.()).toBe('blocked');
    f.angular.element = (element) => ({
        ...original(element),
        injector: () => ({
            get: (name) => {
                if (name === 'MemberService') return { getCurrentMember: () => f.member };
                f.member.id = 'other';
                return { boostPhoto: f.boostPhoto };
            },
        }),
    });
    expect(await run?.()).toBe('blocked');
    expect(f.boostPhoto).not.toHaveBeenCalled();
});

test('returns no action for a stale target', () => {
    const f = fixture();
    f.member.id = 'other';
    expect(preparePagePhotoAction(document, f.angular, 'account', f.target, 'photo', 'boost')).toBeNull();
});
