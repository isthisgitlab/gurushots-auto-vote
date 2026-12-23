import { listPageChallenges } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import { preparePageClassicTurbo } from '../../../src/ts/shells/bookmarklet/pageClassicTurbo';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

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
        member: { ranking: { exposure: { exposure_factor: 50 } } },
    };
    let response: unknown = {
        success: true,
        images: [{ first_image: { id: 'a' }, second_image: { id: 'b' }, is_success: null }],
    };
    const request = jest.fn((_input: object) => ({
        subscribe: (observer: { next(value: unknown): void }) => {
            observer.next(response);
            return { unsubscribe: () => {} };
        },
    }));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => ({ challenge }),
            injector: () => ({
                get: (name) => {
                    if (name === 'MemberService') return { getCurrentMember: () => member };
                    if (name === 'NgChallengesService') return { requestService: { request } };
                    return null;
                },
            }),
        }),
    };
    // The site returns the same controller for each lookup.
    const controller = { challenge };
    const stableAngular: SiteAngular = {
        element: (element) => ({ ...angular.element(element), controller: () => controller }),
    };
    const target = listPageChallenges(document, stableAngular, 'account')?.[0];
    if (!target) throw new Error('Missing fixture challenge');
    const transport = preparePageClassicTurbo(document, stableAngular, 'account', target);
    if (!transport) throw new Error('Missing fixture transport');
    return {
        transport,
        angular: stableAngular,
        target,
        member,
        request,
        setResponse: (value: unknown) => {
            response = value;
        },
    };
}

test('reads battles and submits only an offered photo for the bound challenge', async () => {
    const f = fixture();
    expect(await f.transport.getChallengeTurbo('challenge', '')).toEqual({
        battles: [{ firstImageId: 'a', secondImageId: 'b', isSuccess: null }],
    });
    expect(f.request).toHaveBeenCalledWith({
        endPoint: 'get_challenge_turbo',
        body: { challenge_id: 'challenge' },
        endPointController: 'rest',
        getMockData: false,
        mockDataState: 1,
        force: true,
    });
    await expect(f.transport.submitTurboSelection('challenge', 'other', '')).rejects.toThrow();
    f.setResponse({ success: true, is_successful_selection: true, state: 'WON' });
    expect(await f.transport.submitTurboSelection('challenge', 'a', '')).toMatchObject({ ok: true, state: 'WON' });
    expect(f.request).toHaveBeenLastCalledWith(
        expect.objectContaining({
            endPoint: 'submit_challenge_turbo_selection',
            body: { challenge_id: 'challenge', image_id: 'a' },
        }),
    );
    await expect(f.transport.submitTurboSelection('challenge', 'a', '')).rejects.toThrow();
});

test.each([null, {}, { success: false }, { success: true }, false])(
    'does not convert an unclear selection into a wrong answer',
    async (response) => {
        const f = fixture();
        await f.transport.getChallengeTurbo('challenge', '');
        f.setResponse(response);
        await expect(f.transport.submitTurboSelection('challenge', 'a', '')).rejects.toThrow();
        await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow();
        await expect(f.transport.submitTurboSelection('challenge', 'b', '')).rejects.toThrow();
        expect(f.request).toHaveBeenCalledTimes(2);
    },
);

test('accepts a definite wrong answer and blocks a changed account', async () => {
    const f = fixture();
    await f.transport.getChallengeTurbo('challenge', '');
    f.setResponse({ success: true, is_successful_selection: false, state: 'IN_PROGRESS' });
    expect(await f.transport.submitTurboSelection('challenge', 'a', '')).toMatchObject({ ok: false, success: true });
    f.member.id = 'other';
    await expect(f.transport.submitTurboSelection('challenge', 'b', '')).rejects.toThrow();
    expect(f.request).toHaveBeenCalledTimes(2);
});

test('rejects malformed or duplicate battle entries', async () => {
    const f = fixture();
    f.setResponse({
        success: true,
        images: [{ first_image: { id: 'a' }, second_image: { id: 'a' }, is_success: null }],
    });
    await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow();
    await expect(f.transport.submitTurboSelection('challenge', 'a', '')).rejects.toThrow();
});

test.each([null, {}, { success: false }, { success: true, images: [null] }])(
    'rejects malformed battle responses',
    async (response) => {
        const f = fixture();
        f.setResponse(response);
        await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow('Action unavailable');
    },
);

test('rejects a different challenge before making a request', async () => {
    const f = fixture();
    await expect(f.transport.getChallengeTurbo('other', '')).rejects.toThrow('Action unavailable');
    expect(f.request).not.toHaveBeenCalled();
});

test.each(['error', 'complete', 'throw'] as const)('rejects a failed classic subscription: %s', async (mode) => {
    const f = fixture();
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            if (mode === 'throw') throw new Error('offline');
            const full = observer as typeof observer & { error(): void; complete(): void };
            if (mode === 'error') full.error();
            else full.complete();
            return { unsubscribe: () => {} };
        },
    }));
    await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow('Action unavailable');
});

test('rejects invalid setup, missing services, and account changes during a request', async () => {
    const f = fixture();
    expect(preparePageClassicTurbo(document, f.angular, '', f.target)).toBeNull();
    f.member.id = 'other';
    expect(preparePageClassicTurbo(document, f.angular, 'account', f.target)).toBeNull();
    f.member.id = 'account';
    const original = f.angular.element;
    f.angular.element = (element) => ({
        ...original(element),
        injector: () => ({ get: (name) => (name === 'MemberService' ? { getCurrentMember: () => f.member } : null) }),
    });
    await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow();
    f.angular.element = original;
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            f.member.id = 'other';
            observer.next({ success: true, images: [] });
            return { unsubscribe: () => {} };
        },
    }));
    await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow();
});

test('rejects an asynchronous unsubscribe failure and duplicate response', async () => {
    const f = fixture();
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            queueMicrotask(() => {
                observer.next({ success: true, images: [] });
                observer.next(null);
            });
            return {
                unsubscribe: () => {
                    throw new Error('unsubscribe');
                },
            };
        },
    }));
    await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow();
});

test('does not offer photos in completed battles', async () => {
    const f = fixture();
    f.setResponse({
        success: true,
        images: [{ first_image: { id: 'a' }, second_image: { id: 'b' }, is_success: true }],
    });
    expect(await f.transport.getChallengeTurbo('challenge', '')).toMatchObject({ battles: [{ isSuccess: true }] });
    await expect(f.transport.submitTurboSelection('challenge', 'a', '')).rejects.toThrow();
});

test('blocks overlapping classic requests', async () => {
    const f = fixture();
    let deliver = (): void => {};
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            deliver = () => observer.next({ success: true, images: [] });
            return { unsubscribe: () => {} };
        },
    }));
    const first = f.transport.getChallengeTurbo('challenge', '');
    await expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow();
    deliver();
    await expect(first).resolves.toEqual({ battles: [] });
});

test('times out a silent classic request', async () => {
    jest.useFakeTimers();
    try {
        const f = fixture();
        const unsubscribe = jest.fn();
        f.request.mockReturnValue({ subscribe: () => ({ unsubscribe }) });
        const result = expect(f.transport.getChallengeTurbo('challenge', '')).rejects.toThrow('Action unavailable');
        jest.advanceTimersByTime(30_000);
        await result;
        expect(unsubscribe).toHaveBeenCalled();
    } finally {
        jest.useRealTimers();
    }
});
