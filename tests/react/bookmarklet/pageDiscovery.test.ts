import { readPageActiveChallenges, readPageDiscovery } from '../../../src/ts/shells/bookmarklet/pageDiscovery';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

function fixture(response: object) {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const request = jest.fn(() => ({
        subscribe: (observer: { next(value: object): void }) => {
            observer.next(response);
            return { unsubscribe() {} };
        },
    }));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) =>
                    name === 'MemberService' ? { getCurrentMember: () => member } : { requestService: { request } },
            }),
        }),
    };
    return { member, angular, request };
}
const item = { id: 'challenge', title: 'Title', start_time: 1, close_time: 2, entries: 1, players: 2, join_coins: 0 };

test('reads the new Turbo state from the active endpoint without relying on a page row', async () => {
    const challenge = {
        ...item,
        type: 'flash',
        member: { ranking: { exposure: { exposure_factor: 67 } }, turbo: { state: 'FREE', mode: 'classic' } },
    };
    const f = fixture({ success: true, challenges: [challenge] });
    const read = () => readPageActiveChallenges(document, f.angular, 'account');
    await expect(read()).resolves.toMatchObject([{ member: { turbo: { state: 'FREE' } } }]);
    challenge.member.turbo.state = 'WON';
    await expect(read()).resolves.toMatchObject([
        { start_time: 1, close_time: 2, member: { turbo: { state: 'WON' } } },
    ]);
    expect(f.request).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ endPoint: 'get_my_active_challenges', body: {}, force: true }),
    );
    f.request.mockImplementationOnce(() => ({
        subscribe: (observer) => {
            f.member.id = 'other';
            observer.next({ success: true, challenges: [challenge] });
            return { unsubscribe() {} };
        },
    }));
    await expect(read()).resolves.toBeNull();
});

test('distinguishes empty active challenges from an unsuccessful or malformed response', async () => {
    for (const [response, expected] of [
        [{ success: true, challenges: [] }, []],
        [{ success: false, challenges: [] }, null],
        [{ success: true }, null],
        [{ success: true, challenges: [null] }, null],
    ] as const) {
        const { angular } = fixture(response);
        await expect(readPageActiveChallenges(document, angular, 'account')).resolves.toEqual(expected);
    }
});

test('reads the requested discovery filter for the bound account', async () => {
    const f = fixture({ success: true, items: [item] });
    await expect(readPageDiscovery(document, f.angular, 'account', 'open')).resolves.toEqual([item]);
    expect(f.request).toHaveBeenCalledWith(
        expect.objectContaining({ endPoint: 'get_member_challenges', body: { filter: 'open' } }),
    );
});

test('fails closed on malformed data or account change', async () => {
    const f = fixture({ success: true, items: [{ ...item, join_coins: 'unknown' }] });
    await expect(readPageDiscovery(document, f.angular, 'account', 'open')).resolves.toBeNull();
    f.member.id = 'other';
    await expect(readPageDiscovery(document, f.angular, 'account', 'upcoming')).resolves.toBeNull();
    expect(f.request).toHaveBeenCalledTimes(1);
});

test('preserves the submit state needed by the paid join guard', async () => {
    const f = fixture({ success: true, items: [{ ...item, member: { submit_state: 'join_unlock' } }] });
    await expect(readPageDiscovery(document, f.angular, 'account', 'open')).resolves.toEqual([
        { ...item, member: { submit_state: 'join_unlock' } },
    ]);
});

test.each([
    { ...item, id: '' },
    { ...item, title: null },
    { ...item, start_time: NaN },
    { ...item, join_coins: -1 },
    { ...item, max_players: 'many' },
    { ...item, member: { submit_state: 1 } },
])('rejects invalid discovery items: %j', async (invalidItem) => {
    const f = fixture({ success: true, items: [invalidItem] });
    await expect(readPageDiscovery(document, f.angular, 'account', 'open')).resolves.toBeNull();
});

test('rejects duplicate ids across numeric and string forms and unsuccessful responses', async () => {
    const duplicates = fixture({
        success: true,
        items: [
            { ...item, id: 2 },
            { ...item, id: '2' },
        ],
    });
    await expect(readPageDiscovery(document, duplicates.angular, 'account', 'open')).resolves.toBeNull();
    const failed = fixture({ success: false, items: [] });
    await expect(readPageDiscovery(document, failed.angular, 'account', 'open')).resolves.toBeNull();
});

test('retains optional valid challenge fields', async () => {
    const full = {
        ...item,
        type: 'flash',
        url: '/x',
        badge: 'badge',
        tags: ['tag'],
        max_players: 5,
        max_photo_submits: 2,
        votes: 3,
    };
    const f = fixture({ success: true, items: [full] });
    await expect(readPageDiscovery(document, f.angular, 'account', 'open')).resolves.toEqual([full]);
});

test('accepts a challenge with no optional price', async () => {
    const withoutPrice: Partial<typeof item> = { ...item };
    delete withoutPrice.join_coins;
    const f = fixture({ success: true, items: [withoutPrice] });
    await expect(readPageDiscovery(document, f.angular, 'account', 'open')).resolves.toEqual([withoutPrice]);
});

test.each(['missing-service', 'throw-service', 'throw-request', 'error', 'complete', 'async'] as const)(
    'handles discovery %s',
    async (mode) => {
        document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
        const unsubscribe = jest.fn();
        const angular: SiteAngular = {
            element: () => ({
                controller: () => null,
                injector: () => ({
                    get: (name) => {
                        if (name === 'MemberService')
                            return { getCurrentMember: () => ({ id: 'account', logged_in: true }) };
                        if (mode === 'missing-service') return null;
                        if (mode === 'throw-service') throw new Error('unavailable');
                        return {
                            requestService: {
                                request: () => {
                                    if (mode === 'throw-request') throw new Error('unavailable');
                                    return {
                                        subscribe: (observer: {
                                            next(value: object): void;
                                            error(): void;
                                            complete(): void;
                                        }) => {
                                            if (mode === 'error') observer.error();
                                            if (mode === 'complete') observer.complete();
                                            if (mode === 'async')
                                                queueMicrotask(() => {
                                                    observer.next({ success: true, items: [item] });
                                                    observer.complete();
                                                });
                                            return { unsubscribe };
                                        },
                                    };
                                },
                            },
                        };
                    },
                }),
            }),
        };
        const result = await readPageDiscovery(document, angular, 'account', 'open');
        expect(result).toEqual(mode === 'async' ? [item] : null);
        if (mode === 'async') expect(unsubscribe).toHaveBeenCalledTimes(1);
    },
);

test('times out a discovery request that never responds', async () => {
    jest.useFakeTimers();
    try {
        document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
        const unsubscribe = jest.fn();
        const angular: SiteAngular = {
            element: () => ({
                controller: () => null,
                injector: () => ({
                    get: (name) =>
                        name === 'MemberService'
                            ? { getCurrentMember: () => ({ id: 'account', logged_in: true }) }
                            : { requestService: { request: () => ({ subscribe: () => ({ unsubscribe }) }) } },
                }),
            }),
        };
        const result = readPageDiscovery(document, angular, 'account', 'open');
        await jest.advanceTimersByTimeAsync(30000);
        await expect(result).resolves.toBeNull();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});
