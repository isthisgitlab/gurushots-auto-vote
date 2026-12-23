import { createBookmarkletSwapHandlers } from '../../src/ts/shells/bookmarklet/bridge/swap';
import * as currency from '../../src/ts/core/services/currencyActions';
import * as settings from '../../src/ts/core/settings';
import { swapBackLedger } from '../../src/ts/core/swapBackStore';
import type { CurrencyStrategy } from '../../src/ts/core/services/currencyActions';
import type { MutationLease } from '../../src/ts/shells/bookmarklet/run/dispatcher';

jest.mock('../../src/ts/core/services/currencyActions', () => ({
    __esModule: true,
    previewSwap: jest.fn(),
    swapEntry: jest.fn(),
    swapBack: jest.fn(),
}));
jest.mock('../../src/ts/core/settings', () => ({ __esModule: true, scenarioSubjectAvailable: jest.fn(() => true) }));
jest.mock('../../src/ts/core/logger', () => ({ __esModule: true }));
jest.mock('../../src/ts/core/swapBackStore', () => ({ __esModule: true, swapBackLedger: { list: jest.fn(() => []) } }));

const strategy = {} as CurrencyStrategy;
const lease: MutationLease = { ownsAccount: () => true, dispatch: async (request) => request.execute(request.target) };
const withLease = async <T>(run: (lease: MutationLease) => Promise<T>) => run(lease);

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(settings.scenarioSubjectAvailable).mockReturnValue(true);
});

test('requires confirmation and a matching single-use preview before a swap', async () => {
    const handlers = await createBookmarkletSwapHandlers(strategy, withLease, () => true);
    jest.mocked(currency.previewSwap).mockResolvedValue({
        ok: true,
        outcome: 'ok',
        candidate: { id: 'new', member_id: 'account' },
    });
    jest.mocked(currency.swapEntry).mockResolvedValue({ ok: true, outcome: 'ok' });
    await expect(handlers['swap-entry-photo'](null, 'challenge', 'old', 'new', false)).resolves.toMatchObject({
        outcome: 'needs-confirm',
    });
    await expect(handlers['swap-entry-photo'](null, 'challenge', 'old', 'new', true)).resolves.toMatchObject({
        outcome: 'stale-candidate',
    });
    await expect(handlers['preview-swap-photo'](null, 'challenge', 'old')).resolves.toMatchObject({
        success: true,
        candidate: { id: 'new' },
    });
    await expect(handlers['swap-entry-photo'](null, 'challenge', 'old', 'new', true)).resolves.toEqual({
        success: true,
        outcome: 'ok',
    });
    await expect(handlers['swap-entry-photo'](null, 'challenge', 'old', 'new', true)).resolves.toMatchObject({
        outcome: 'stale-candidate',
    });
    expect(currency.swapEntry).toHaveBeenCalledTimes(1);
});

test('propagates uncertain swap-back and returns ledger entries', async () => {
    const handlers = await createBookmarkletSwapHandlers(strategy, withLease, () => true);
    jest.mocked(currency.swapBack).mockResolvedValue({ ok: false, outcome: 'unclear' });
    await expect(handlers['swap-back-entry-photo'](null, 'challenge', 'old', true)).resolves.toMatchObject({
        outcome: 'unclear',
    });
    await expect(handlers['get-swap-backs'](null, 'challenge')).resolves.toEqual({ success: true, items: [] });
    expect(swapBackLedger.list).toHaveBeenCalledWith('challenge');
});

test('rejects invalid input and unavailable scenario subjects', async () => {
    const handlers = await createBookmarkletSwapHandlers(strategy, withLease, () => true);
    await expect(handlers['preview-swap-photo'](null, 0, 'old')).resolves.toMatchObject({ outcome: 'invalid-args' });
    await expect(handlers['get-swap-backs'](null, 0)).resolves.toMatchObject({ outcome: 'invalid-args', items: [] });
    jest.mocked(settings.scenarioSubjectAvailable).mockReturnValue(false);
    await expect(handlers['preview-swap-photo'](null, 'challenge', 'old')).resolves.toMatchObject({
        outcome: 'not-available',
    });
    await expect(handlers['swap-back-entry-photo'](null, 'challenge', 'old', true)).resolves.toMatchObject({
        outcome: 'not-available',
    });
});

test('returns busy when account ownership is unavailable', async () => {
    const handlers = await createBookmarkletSwapHandlers(
        strategy,
        async () => null,
        () => true,
    );
    await expect(handlers['preview-swap-photo'](null, 'challenge', 'old')).resolves.toMatchObject({ outcome: 'busy' });
    await expect(handlers['swap-back-entry-photo'](null, 'challenge', 'old', true)).resolves.toMatchObject({
        outcome: 'busy',
    });
    await expect(handlers['get-swap-backs'](null, 'challenge')).resolves.toMatchObject({ outcome: 'busy', items: [] });
});

test('validates spend identifiers and propagates a refused swap back', async () => {
    const handlers = await createBookmarkletSwapHandlers(strategy, withLease, () => true);
    await expect(handlers['swap-entry-photo'](null, 0, 'old', 'new', true)).resolves.toMatchObject({
        outcome: 'invalid-args',
    });
    jest.mocked(currency.swapBack).mockResolvedValue({ ok: false, outcome: 'no-balance' });
    await expect(handlers['swap-back-entry-photo'](null, 'challenge', 'old', true)).resolves.toMatchObject({
        outcome: 'no-balance',
    });
});

test('uses the fallback outcome when the lease blocks without executing', async () => {
    const blocked: MutationLease = { ownsAccount: () => true, dispatch: async () => 'blocked' };
    const handlers = await createBookmarkletSwapHandlers(
        strategy,
        async (run) => run(blocked),
        () => true,
    );
    await expect(handlers['swap-back-entry-photo'](null, 'challenge', 'old', true)).resolves.toMatchObject({
        outcome: 'api-failed',
    });
});

test('reports failed previews and account readiness changes', async () => {
    const handlers = await createBookmarkletSwapHandlers(strategy, withLease, () => false);
    jest.mocked(currency.previewSwap).mockResolvedValueOnce({ ok: false, outcome: 'no-alternative' });
    await expect(handlers['preview-swap-photo'](null, 'challenge', 'old')).resolves.toMatchObject({
        outcome: 'no-alternative',
    });
    jest.mocked(currency.previewSwap).mockResolvedValueOnce({
        ok: true,
        outcome: 'ok',
        candidate: { id: 'new', member_id: 'account' },
    });
    await expect(handlers['preview-swap-photo'](null, 'challenge', 'old')).resolves.toMatchObject({
        outcome: 'not-available',
    });
});

test('maps saved swap-back records for the renderer', async () => {
    jest.mocked(swapBackLedger.list).mockReturnValueOnce([
        { currentId: 'new', previousId: 'old', previousMemberId: 'account', kind: 'boost', at: 1 },
    ]);
    const handlers = await createBookmarkletSwapHandlers(strategy, withLease, () => true);
    await expect(handlers['get-swap-backs'](null, 'challenge')).resolves.toEqual({
        success: true,
        items: [{ currentId: 'new', previousId: 'old', previousMemberId: 'account', kind: 'boost' }],
    });
});
