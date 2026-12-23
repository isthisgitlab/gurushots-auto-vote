import { listPageChallenges } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import { preparePageLibraryAction, readPageLibrary } from '../../../src/ts/shells/bookmarklet/pageLibrary';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import type { PageLibraryQuery } from '../../../src/ts/shells/bookmarklet/pageLibrary';

function fixture() {
    document.body.innerHTML = '<ng1-challenges-joined><challenges-item></challenges-item></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const challenge = {
        id: 'challenge',
        title: 'Title',
        type: 'flash',
        start_time: new Date(1000),
        close_time: new Date(2000),
        entries: 1,
        players: 2,
        member: { ranking: { exposure: { exposure_factor: 50 }, entries: [{ id: 'old' }] } },
    };
    const controller = { challenge };
    const getPhotosPrivate = jest
        .fn<Promise<object>, [PageLibraryQuery]>()
        .mockResolvedValue({ success: true, items: [{ id: 'new' }] });
    const submitToChallenge = jest
        .fn<Promise<object>, [string[], string, string]>()
        .mockResolvedValue({ success: true });
    const swap = jest.fn<Promise<object>, [string, string, string]>().mockResolvedValue({ success: true });
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({
                get: (name) => {
                    if (name === 'MemberService') return { getCurrentMember: () => member };
                    if (name === 'PhotosManager') return { getPhotosPrivate };
                    if (name === 'challengeService') return { submitToChallenge, swap };
                    return null;
                },
            }),
        }),
    };
    const target = listPageChallenges(document, angular, 'account')?.[0];
    if (!target) throw new Error('Missing fixture challenge');
    return { member, controller, angular, target, getPhotosPrivate, submitToChallenge, swap };
}

test('reads the library through the site service', async () => {
    const f = fixture();
    const query: PageLibraryQuery = {
        c_id: 'challenge',
        member_id: 'account',
        order: 'votes',
        sort: 'desc',
        start: 0,
        limit: 50,
        search: null,
        usage: 'submit',
    };
    expect(await readPageLibrary(document, f.angular, 'account', f.target, query)).toEqual({
        success: true,
        items: [{ id: 'new' }],
    });
    expect(f.getPhotosPrivate).toHaveBeenCalledWith(query);
    expect(
        await readPageLibrary(document, f.angular, 'account', f.target, { ...query, member_id: 'other' }),
    ).toBeNull();
});

test('dispatches each action once through the site service', async () => {
    const f = fixture();
    const submit = preparePageLibraryAction(document, f.angular, 'account', f.target, {
        kind: 'submit',
        photoIds: ['new'],
    });
    expect(await submit?.()).toBe('confirmed');
    expect(f.submitToChallenge).toHaveBeenCalledWith(['new'], 'challenge', 'flash');
    expect(await submit?.()).toBe('blocked');
    const swap = preparePageLibraryAction(document, f.angular, 'account', f.target, {
        kind: 'swap',
        oldPhotoId: 'old',
        newPhotoId: 'new',
    });
    expect(await swap?.()).toBe('confirmed');
    expect(f.swap).toHaveBeenCalledWith('challenge', 'old', 'new');
});

test('blocks account changes and reports interrupted calls as uncertain', async () => {
    const f = fixture();
    const run = preparePageLibraryAction(document, f.angular, 'account', f.target, {
        kind: 'swap',
        oldPhotoId: 'old',
        newPhotoId: 'new',
    });
    f.member.id = 'other';
    expect(await run?.()).toBe('blocked');
    expect(f.swap).not.toHaveBeenCalled();
    f.member.id = 'account';
    f.swap.mockRejectedValue(new Error('interrupted'));
    expect(await run?.()).toBe('uncertain');
});

test('blocks a replaced challenge and classifies a refusal', async () => {
    const f = fixture();
    const action = { kind: 'submit' as const, photoIds: ['new'] };
    const run = preparePageLibraryAction(document, f.angular, 'account', f.target, action);
    f.controller.challenge = { ...f.controller.challenge };
    expect(await run?.()).toBe('blocked');
    expect(f.submitToChallenge).not.toHaveBeenCalled();
    const next = fixture();
    next.submitToChallenge.mockResolvedValue({ success: false });
    expect(await preparePageLibraryAction(document, next.angular, 'account', next.target, action)?.()).toBe('refused');
});

test('rejects invalid photo selections before dispatch', () => {
    const f = fixture();
    for (const photoIds of [[], [''], ['same', 'same']]) {
        expect(
            preparePageLibraryAction(document, f.angular, 'account', f.target, { kind: 'submit', photoIds }),
        ).toBeNull();
    }
    expect(f.submitToChallenge).not.toHaveBeenCalled();
});

test('returns null for a failed or stale library read', async () => {
    const f = fixture();
    const query: PageLibraryQuery = {
        c_id: 'challenge',
        member_id: 'account',
        start: 0,
        limit: 10,
        search: null,
        usage: 'submit',
    };
    expect(await readPageLibrary(document, f.angular, 'account', f.target, { ...query, c_id: 'other' })).toBeNull();
    f.getPhotosPrivate.mockRejectedValueOnce(new Error('offline'));
    expect(await readPageLibrary(document, f.angular, 'account', f.target, query)).toBeNull();
    f.getPhotosPrivate.mockImplementationOnce(async () => {
        f.member.id = 'other';
        return { success: true };
    });
    expect(await readPageLibrary(document, f.angular, 'account', f.target, query)).toBeNull();
});

test('treats ambiguous or stale submission responses as uncertain', async () => {
    const f = fixture();
    f.submitToChallenge.mockResolvedValueOnce({});
    const action = { kind: 'submit' as const, photoIds: ['new'] };
    expect(await preparePageLibraryAction(document, f.angular, 'account', f.target, action)?.()).toBe('uncertain');
    f.submitToChallenge.mockImplementationOnce(async () => {
        f.member.id = 'other';
        return { success: true };
    });
    expect(await preparePageLibraryAction(document, f.angular, 'account', f.target, action)?.()).toBe('uncertain');
});

test('blocks missing site services and changes during service lookup', async () => {
    const f = fixture();
    let change = false;
    const angular: SiteAngular = {
        element: (row) => {
            const element = f.angular.element(row);
            return {
                ...element,
                injector: () => ({
                    get: (name) => {
                        if (name === 'PhotosManager') return null;
                        if (name === 'challengeService') {
                            if (change) f.member.id = 'other';
                            return {};
                        }
                        return element.injector()?.get(name);
                    },
                }),
            };
        },
    };
    const query: PageLibraryQuery = {
        c_id: 'challenge',
        member_id: 'account',
        start: 0,
        limit: 1,
        search: null,
        usage: 'submit',
    };
    expect(await readPageLibrary(document, angular, 'account', f.target, query)).toBeNull();
    for (const action of [
        { kind: 'submit' as const, photoIds: ['new'] },
        { kind: 'swap' as const, oldPhotoId: 'old', newPhotoId: 'new' },
    ]) {
        expect(await preparePageLibraryAction(document, angular, 'account', f.target, action)?.()).toBe('blocked');
    }
    change = true;
    expect(
        await preparePageLibraryAction(document, angular, 'account', f.target, {
            kind: 'submit',
            photoIds: ['new'],
        })?.(),
    ).toBe('blocked');
});

test('blocks when account inspection throws or becomes stale', async () => {
    const f = fixture();
    const throwing: SiteAngular = {
        element: () => {
            throw new Error('page removed');
        },
    };
    const action = { kind: 'submit' as const, photoIds: ['new'] };
    expect(preparePageLibraryAction(document, throwing, 'account', f.target, action)).toBeNull();
    f.member.id = 'other';
    expect(preparePageLibraryAction(document, f.angular, 'account', f.target, action)).toBeNull();
    f.member.id = 'account';
    const run = preparePageLibraryAction(document, f.angular, 'account', f.target, action);
    const spy = jest.spyOn(f.angular, 'element').mockImplementation(() => {
        throw new Error('page removed');
    });
    expect(await run?.()).toBe('blocked');
    spy.mockRestore();
});

test('rechecks the account immediately after resolving the submission service', async () => {
    const f = fixture();
    const angular: SiteAngular = {
        element: (row) => {
            const element = f.angular.element(row);
            return {
                ...element,
                injector: () => ({
                    get: (name) => {
                        const result = element.injector()?.get(name);
                        if (name === 'challengeService') f.member.id = 'other';
                        return result;
                    },
                }),
            };
        },
    };
    const run = preparePageLibraryAction(document, angular, 'account', f.target, { kind: 'submit', photoIds: ['new'] });
    expect(await run?.()).toBe('blocked');
    expect(f.submitToChallenge).not.toHaveBeenCalled();
});

test('blocks preparation and dispatch when the page cannot be inspected', async () => {
    const f = fixture();
    const action = { kind: 'submit' as const, photoIds: ['new'] };
    const run = preparePageLibraryAction(document, f.angular, 'account', f.target, action);
    const query = jest.spyOn(document, 'querySelectorAll').mockImplementation(() => {
        throw new Error('page unavailable');
    });
    try {
        expect(preparePageLibraryAction(document, f.angular, 'account', f.target, action)).toBeNull();
        expect(await run?.()).toBe('blocked');
        expect(f.submitToChallenge).not.toHaveBeenCalled();
    } finally {
        query.mockRestore();
    }
});
