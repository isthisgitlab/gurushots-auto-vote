import { createPageRewards } from '../../../src/ts/shells/bookmarklet/pageRewards';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

test('reads fresh lists and classifies claims for the current account', async () => {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const observable = (value: object) => ({
        subscribe: (observer: { next(value: object): void }) => {
            observer.next(value);
            return { unsubscribe: () => {} };
        },
    });
    const request = jest.fn(({ endPoint }: { endPoint: string }) =>
        observable(
            endPoint === 'get_my_missions'
                ? { success: true, list: [{ id: 'mission' }] }
                : { success: true, completed_challenges: [{ id: 'challenge' }] },
        ),
    );
    const claimRewards = jest.fn(() => observable({ success: true }));
    const claimResources = jest.fn(async () => ({ success: true }));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) => {
                    if (name === 'MemberService') return { getCurrentMember: () => member };
                    if (name === 'NgChallengesService') return { requestService: { request } };
                    if (name === 'MissionsService') return { claimRewards };
                    if (name === 'RestManager') return { claimResources };
                    return null;
                },
            }),
        }),
    };
    const rewards = createPageRewards(document, angular, 'account');
    expect(await rewards.readMissions()).toEqual([{ id: 'mission' }]);
    expect(await rewards.readCompletedChallenges(0, 20)).toEqual([{ id: 'challenge' }]);
    const mission = rewards.prepareClaim('mission', 'mission');
    expect(await mission?.()).toBe('confirmed');
    expect(await mission?.()).toBe('blocked');
    claimRewards.mockReturnValueOnce(observable({ success: false }));
    expect(await rewards.prepareClaim('mission', 'mission')?.()).toBe('refused');
    claimResources.mockImplementationOnce(async () => {
        member.id = 'other';
        return { success: true };
    });
    expect(await rewards.prepareClaim('challenge', 'challenge')?.()).toBe('uncertain');
    member.id = 'account';
    const challenge = rewards.prepareClaim('challenge', 'challenge');
    member.id = 'other';
    expect(await challenge?.()).toBe('blocked');
    expect(claimResources).toHaveBeenCalledTimes(1);
    document.body.innerHTML = '';
});

function rewardFixture() {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const services: Record<string, unknown> = {};
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) => (name === 'MemberService' ? { getCurrentMember: () => member } : services[name]),
            }),
        }),
    };
    return { member, services, rewards: createPageRewards(document, angular, 'account') };
}

test('rejects invalid reward lists and pagination', async () => {
    const f = rewardFixture();
    const request = jest.fn(() => ({
        subscribe: (observer: { next(value: unknown): void }) => {
            observer.next({ success: true, list: [{ id: '' }], completed_challenges: [{ id: null }] });
            return { unsubscribe: () => {} };
        },
    }));
    f.services.NgChallengesService = { requestService: { request } };
    expect(await f.rewards.readMissions()).toBeNull();
    expect(await f.rewards.readCompletedChallenges(0, 10)).toBeNull();
    expect(await f.rewards.readCompletedChallenges(-1, 10)).toBeNull();
    expect(await f.rewards.readCompletedChallenges(0, 0)).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
});

test('handles missing services, observable errors and empty completion', async () => {
    const f = rewardFixture();
    expect(await f.rewards.readMissions()).toBeNull();
    f.services.NgChallengesService = {
        requestService: {
            request: () => ({
                subscribe: (observer: { error(): void }) => {
                    observer.error();
                    return { unsubscribe: () => {} };
                },
            }),
        },
    };
    expect(await f.rewards.readMissions()).toBeNull();
    f.services.NgChallengesService = {
        requestService: {
            request: () => ({
                subscribe: (observer: { complete(): void }) => {
                    observer.complete();
                    return { unsubscribe: () => {} };
                },
            }),
        },
    };
    expect(await f.rewards.readMissions()).toBeNull();
    f.services.NgChallengesService = {
        requestService: {
            request: () => {
                throw new Error('offline');
            },
        },
    };
    expect(await f.rewards.readMissions()).toBeNull();
});

test('classifies invalid claim services and ambiguous responses', async () => {
    const f = rewardFixture();
    expect(f.rewards.prepareClaim('mission', '')).toBeNull();
    expect(f.rewards.prepareClaim('mission', Number.NaN)).toBeNull();
    expect(await f.rewards.prepareClaim('mission', 1)?.()).toBe('blocked');
    f.services.MissionsService = { claimRewards: () => ({}) };
    const mission = f.rewards.prepareClaim('mission', 1);
    expect(await mission?.()).toBe('uncertain');
    expect(await mission?.()).toBe('blocked');
    f.services.RestManager = { claimResources: async () => ({ success: false }) };
    expect(await f.rewards.prepareClaim('challenge', 2)?.()).toBe('refused');
    f.services.RestManager = { claimResources: async () => ({}) };
    expect(await f.rewards.prepareClaim('challenge', 2)?.()).toBe('uncertain');
    f.services.RestManager = {
        claimResources: async () => {
            throw new Error('offline');
        },
    };
    expect(await f.rewards.prepareClaim('challenge', 2)?.()).toBe('uncertain');
});

test('expires an observable that never responds and unsubscribes', async () => {
    jest.useFakeTimers();
    try {
        const f = rewardFixture();
        const unsubscribe = jest.fn();
        f.services.NgChallengesService = {
            requestService: { request: () => ({ subscribe: () => ({ unsubscribe }) }) },
        };
        const result = f.rewards.readMissions();
        jest.advanceTimersByTime(30_000);
        expect(await result).toBeNull();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});

test('classifies claim exceptions before and after dispatch', async () => {
    const f = rewardFixture();
    Object.defineProperty(f.services, 'MissionsService', {
        get: () => {
            throw new Error('offline');
        },
        configurable: true,
    });
    expect(await f.rewards.prepareClaim('mission', 'mission')?.()).toBe('blocked');
    Object.defineProperty(f.services, 'MissionsService', {
        value: {
            claimRewards: () => {
                throw new Error('offline');
            },
        },
    });
    expect(await f.rewards.prepareClaim('mission', 'mission')?.()).toBe('uncertain');
});

test.each([true, false, undefined])('classifies challenge claims with success %s', async (success) => {
    const f = rewardFixture();
    f.services.RestManager = { claimResources: async () => ({ success }) };
    expect(await f.rewards.prepareClaim('challenge', 'challenge')?.()).toBe(
        success === true ? 'confirmed' : success === false ? 'refused' : 'uncertain',
    );
});

test('handles a subscription that throws and a duplicate notification', async () => {
    const f = rewardFixture();
    f.services.NgChallengesService = {
        requestService: {
            request: () => ({
                subscribe: () => {
                    throw new Error('offline');
                },
            }),
        },
    };
    expect(await f.rewards.readMissions()).toBeNull();
    f.services.NgChallengesService = {
        requestService: {
            request: () => ({
                subscribe: (observer: { next(value: object): void }) => {
                    observer.next({ success: true, list: [] });
                    observer.next({ success: false });
                    return { unsubscribe: () => {} };
                },
            }),
        },
    };
    expect(await f.rewards.readMissions()).toEqual([]);
});

test('blocks missing claim methods and preserves an ambiguous mission response', async () => {
    const f = rewardFixture();
    f.services.MissionsService = {};
    f.services.RestManager = {};
    expect(await f.rewards.prepareClaim('mission', 'id')?.()).toBe('blocked');
    expect(await f.rewards.prepareClaim('challenge', 'id')?.()).toBe('blocked');
    f.services.MissionsService = {
        claimRewards: () => ({
            subscribe: (observer: { next(value: object): void }) => {
                observer.next({});
                return { unsubscribe: () => {} };
            },
        }),
    };
    expect(await f.rewards.prepareClaim('mission', 'id')?.()).toBe('uncertain');
});

test('rejects stale reads and missing page roots', async () => {
    const f = rewardFixture();
    document.body.innerHTML = '';
    expect(await f.rewards.readMissions()).toBeNull();
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    f.services.NgChallengesService = {
        requestService: {
            request: () => {
                f.member.id = 'other';
                return { subscribe: () => ({ unsubscribe: () => {} }) };
            },
        },
    };
    expect(await f.rewards.readMissions()).toBeNull();
    f.member.id = 'account';
    f.services.NgChallengesService = {
        requestService: {
            request: () => ({
                subscribe: (observer: { next(value: object): void }) => {
                    f.member.id = 'other';
                    observer.next({ success: true, list: [] });
                    return { unsubscribe: () => {} };
                },
            }),
        },
    };
    expect(await f.rewards.readMissions()).toBeNull();
});

test('keeps a mission claim uncertain when its account changes during the response', async () => {
    const f = rewardFixture();
    f.services.MissionsService = {
        claimRewards: () => ({
            subscribe: (observer: { next(value: object): void }) => {
                f.member.id = 'other';
                observer.next({ success: true });
                return { unsubscribe: () => {} };
            },
        }),
    };
    expect(await f.rewards.prepareClaim('mission', 'id')?.()).toBe('uncertain');
});
