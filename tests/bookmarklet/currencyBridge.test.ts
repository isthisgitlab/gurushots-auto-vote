/** @jest-environment @happy-dom/jest-environment */
import { dispatchPageCurrencyAction } from '../../src/ts/shells/bookmarklet/bridge/currency';
import type { MutationLease } from '../../src/ts/shells/bookmarklet/run/dispatcher';
import type { SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';

test('requires a valid id and explicit confirmation before dispatch', async () => {
    const dispatch = jest.fn();
    const lease: MutationLease = { ownsAccount: () => true, dispatch };
    const angular: SiteAngular = {
        element: () => {
            throw new Error('unexpected page access');
        },
    };
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 0, 'fill', true),
    ).resolves.toMatchObject({ success: false, outcome: 'invalid-args' });
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 'challenge', 'key', false),
    ).resolves.toMatchObject({ success: false, outcome: 'needs-confirm' });
    expect(dispatch).not.toHaveBeenCalled();
});

test('guards scheduled currency actions and propagates confirmed and unclear results', async () => {
    const { createPageCurrencyStrategy, guardAutomaticCurrency } =
        await import('../../src/ts/shells/bookmarklet/bridge/currency');
    const angular: SiteAngular = {
        element: () => {
            throw new Error('unexpected page access');
        },
    };
    const strategy = createPageCurrencyStrategy(document, angular, 'account');
    const key = jest.fn(async () => ({ ok: true, raw: { success: true } }));
    const fill = jest.fn(async () => ({ ok: false, raw: null, unclear: true }));
    const swap = jest.fn(async () => ({ ok: false, raw: null }));
    strategy.keyUnlock = key;
    strategy.exposureAutofill = fill;
    strategy.swapPhoto = swap;
    const unclear = jest.fn();
    const controller = new AbortController();
    const lease: MutationLease = {
        ownsAccount: () => true,
        dispatch: async (request) => {
            if (!(await request.validate('account', request.target))) return 'blocked';
            return request.execute(request.target);
        },
    };
    const guarded = guardAutomaticCurrency(strategy, lease, controller.signal, unclear);
    await expect(guarded.keyUnlock('challenge', 'account')).resolves.toEqual({ ok: true, raw: { success: true } });
    await expect(guarded.exposureAutofill('challenge', 'account', 'token')).resolves.toEqual({
        ok: false,
        raw: null,
        unclear: true,
    });
    await expect(guarded.swapPhoto('challenge', 'old', 'new', 'account')).resolves.toEqual({ ok: false, raw: null });
    expect(unclear).toHaveBeenCalledTimes(1);
    controller.abort();
    await expect(guarded.keyUnlock('challenge', 'account')).resolves.toEqual({ ok: false, raw: null });
    expect(key).toHaveBeenCalledTimes(1);
});
