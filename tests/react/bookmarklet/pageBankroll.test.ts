import { readPageBankroll } from '../../../src/ts/shells/bookmarklet/pageBankroll';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

function fixture(response: object) {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const getBankroll = jest.fn(() => ({
        subscribe: (observer: { next(value: object): void }) => {
            observer.next(response);
            return { unsubscribe() {} };
        },
    }));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) => (name === 'MemberService' ? { getCurrentMember: () => member } : { getBankroll }),
            }),
        }),
    };
    return { member, angular, getBankroll };
}

test('reads and normalizes a signed-in account bankroll', async () => {
    const f = fixture({
        success: true,
        bankroll: {
            challenges: [
                { type: 'KEYS', amount: '2' },
                { type: 'FILLS', amount: 3 },
            ],
        },
    });
    await expect(readPageBankroll(document, f.angular, 'account')).resolves.toEqual({
        keys: 2,
        swaps: 0,
        fills: 3,
        coins: 0,
    });
});

test('rejects malformed balance and a different account', async () => {
    const f = fixture({ success: true, bankroll: { challenges: [{ type: 'KEYS', amount: 'bad' }] } });
    await expect(readPageBankroll(document, f.angular, 'account')).resolves.toBeNull();
    f.member.id = 'other';
    await expect(readPageBankroll(document, f.angular, 'account')).resolves.toBeNull();
    expect(f.getBankroll).toHaveBeenCalledTimes(1);
});

test('ignores unknown bankroll entries and reads supported balances', async () => {
    const f = fixture({
        success: true,
        bankroll: {
            challenges: [
                null,
                { type: 'OTHER', amount: 8 },
                { type: 'SWAPS', amount: '4' },
                { type: 'COINS', amount: 12 },
            ],
        },
    });
    await expect(readPageBankroll(document, f.angular, 'account')).resolves.toEqual({
        keys: 0,
        swaps: 4,
        fills: 0,
        coins: 12,
    });
});

test.each([{ success: false }, { success: true, bankroll: { challenges: [{ type: 'KEYS', amount: '' }] } }])(
    'rejects an invalid bankroll response',
    async (response) => {
        const f = fixture(response);
        await expect(readPageBankroll(document, f.angular, 'account')).resolves.toBeNull();
    },
);

test('rejects a missing bankroll service and an injector failure', async () => {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) => {
                    if (name === 'MemberService')
                        return { getCurrentMember: () => ({ id: 'account', logged_in: true }) };
                    return null;
                },
            }),
        }),
    };
    await expect(readPageBankroll(document, angular, 'account')).resolves.toBeNull();
    const throwing: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) => {
                    if (name === 'MemberService')
                        return { getCurrentMember: () => ({ id: 'account', logged_in: true }) };
                    throw new Error('service unavailable');
                },
            }),
        }),
    };
    await expect(readPageBankroll(document, throwing, 'account')).resolves.toBeNull();
});

test.each(['error', 'complete', 'throw', 'account-change'] as const)(
    'handles bankroll %s during a request',
    async (mode) => {
        document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
        const member = { id: 'account', logged_in: true };
        const angular: SiteAngular = {
            element: () => ({
                controller: () => null,
                injector: () => ({
                    get: (name) =>
                        name === 'MemberService'
                            ? { getCurrentMember: () => member }
                            : {
                                  getBankroll: () => {
                                      if (mode === 'throw') throw new Error('unavailable');
                                      return {
                                          subscribe: (observer: {
                                              next(value: object): void;
                                              error(): void;
                                              complete(): void;
                                          }) => {
                                              if (mode === 'error') observer.error();
                                              if (mode === 'complete') observer.complete();
                                              if (mode === 'account-change') {
                                                  member.id = 'other';
                                                  observer.next({ success: true, bankroll: { challenges: [] } });
                                              }
                                              return { unsubscribe() {} };
                                          },
                                      };
                                  },
                              },
                }),
            }),
        };
        await expect(readPageBankroll(document, angular, 'account')).resolves.toBeNull();
    },
);

test('unsubscribes an asynchronous bankroll response and ignores later notifications', async () => {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const unsubscribe = jest.fn();
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) =>
                    name === 'MemberService'
                        ? { getCurrentMember: () => ({ id: 'account', logged_in: true }) }
                        : {
                              getBankroll: () => ({
                                  subscribe: (observer: { next(value: object): void; complete(): void }) => {
                                      queueMicrotask(() => {
                                          observer.next({ success: true, bankroll: { challenges: [] } });
                                          observer.complete();
                                      });
                                      return { unsubscribe };
                                  },
                              }),
                          },
            }),
        }),
    };
    await expect(readPageBankroll(document, angular, 'account')).resolves.toEqual({
        keys: 0,
        swaps: 0,
        fills: 0,
        coins: 0,
    });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

test('times out a bankroll request that never responds', async () => {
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
                            : { getBankroll: () => ({ subscribe: () => ({ unsubscribe }) }) },
                }),
            }),
        };
        const result = readPageBankroll(document, angular, 'account');
        await jest.advanceTimersByTimeAsync(30000);
        await expect(result).resolves.toBeNull();
        expect(unsubscribe).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});
