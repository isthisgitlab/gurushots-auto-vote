/** @jest-environment @happy-dom/jest-environment */
import { createAppRuntimeHandlers } from '../../src/ts/shells/bookmarklet/appRuntimeHandlers';
import type { AppRuntimeContext } from '../../src/ts/shells/bookmarklet/appRuntimeContext';
import { invalid } from '../helpers/invalid';
import { buildPhotoTools } from '../../src/ts/core/ipc/actions/entries';
import { dispatchPageSubmission } from '../../src/ts/shells/bookmarklet/bridge/library';
import { joinChallengeSingle, forgetUnconfirmedPayment } from '../../src/ts/core/services/joinChallenges';
import { createGuardedPageJoin } from '../../src/ts/shells/bookmarklet/bridge/join';
import { listPageChallenges } from '../../src/ts/shells/bookmarklet/pageAdapter';
import { readPageBankroll } from '../../src/ts/shells/bookmarklet/pageBankroll';
import { dispatchPageCurrencyAction } from '../../src/ts/shells/bookmarklet/bridge/currency';
import { submitPagePickedPhotos } from '../../src/ts/shells/bookmarklet/bridge/library';
import { discardPendingWrites, resumeWrites } from '../../src/ts/core/settings/storage';

jest.mock('../../src/ts/core/ipc/actions/entries', () => {
    const actual = jest.requireActual<typeof import('../../src/ts/core/ipc/actions/entries')>(
        '../../src/ts/core/ipc/actions/entries',
    );
    return { __esModule: true, ...actual, buildPhotoTools: jest.fn(actual.buildPhotoTools) };
});
jest.mock('../../src/ts/shells/bookmarklet/bridge/swap', () => ({
    createBookmarkletSwapHandlers: jest.fn(async () => ({})),
}));

jest.mock('../../src/ts/core/services/joinChallenges', () => ({
    joinChallengeSingle: jest.fn(),
    forgetUnconfirmedPayment: jest.fn(),
    isAutoJoinActive: jest.fn(() => false),
}));
jest.mock('../../src/ts/shells/bookmarklet/bridge/join', () => ({ createGuardedPageJoin: jest.fn(async () => ({})) }));
jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({ listPageChallenges: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pageDiscovery', () => ({ readPageDiscovery: jest.fn(async () => []) }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/discovery', () => ({
    getPageDiscovery: jest.fn(async () => ({ success: true, items: [] })),
}));
jest.mock('../../src/ts/shells/bookmarklet/pageBankroll', () => ({ readPageBankroll: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/currency', () => ({ dispatchPageCurrencyAction: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/library', () => ({
    createBookmarkletLibraryHandlers: () => ({ 'get-library-photos': jest.fn(async () => ({ success: true })) }),
    dispatchPageSubmission: jest.fn(),
    submitPagePickedPhotos: jest.fn(),
}));
jest.mock('../../src/ts/core/settings/storage', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/settings/storage')>('../../src/ts/core/settings/storage'),
    discardPendingWrites: jest.fn(async () => {}),
    resumeWrites: jest.fn(),
}));

async function setup(overrides: Partial<AppRuntimeContext> = {}) {
    const operation = { cycle: null as AbortController | null };
    const recordLog = jest.fn();
    const context = invalid<AppRuntimeContext>({
        win: window,
        doc: document,
        angular: {},
        account: 'synthetic',
        accountScope: 'synthetic',
        operation,
        isAccountReady: () => false,
        invalidate: jest.fn(),
        rememberRoster: jest.fn(async () => false),
        recordLog,
        withLease: async () => null,
        currentLease: () => null,
        currencyStrategy: {},
        libraryDeps: {},
        ...overrides,
    });
    const actions = {
        photoAction: jest.fn(async () => ({ success: true })),
        playTurbo: jest.fn(async () => ({ success: true })),
        voteManually: jest.fn(async () => ({ success: true })),
    };
    const runCycle = jest.fn(async () => ({ success: true }));
    const handlers = await createAppRuntimeHandlers(context, invalid({}), invalid(actions), invalid(runCycle));
    return { handlers, actions, runCycle, operation, recordLog, context };
}

test('rejects invalid IPC arguments before acquiring a lease', async () => {
    const { handlers } = await setup();
    expect(await handlers['get-open-chosen-annotations'](null, invalid('bad'))).toEqual({
        success: false,
        error: 'invalid-args',
    });
    expect(await handlers['get-open-chosen-annotations'](null, [invalid({})])).toEqual({
        success: false,
        error: 'invalid-args',
    });
    expect(await handlers['join-challenge'](null, invalid({}))).toEqual({ success: false, error: 'invalid-args' });
    expect(await handlers['join-challenge'](null, '1', true, -1)).toEqual({ success: false, error: 'invalid-args' });
    expect(await handlers['join-challenge'](null, '1', true, NaN)).toEqual({ success: false, error: 'invalid-args' });
    expect(await handlers['forget-unconfirmed-payment'](null, 'abc')).toEqual({
        success: false,
        error: 'invalid-args',
    });
});

test('returns route-specific failures when a lease is unavailable', async () => {
    const { handlers } = await setup();
    expect(await handlers['get-log-backlog']()).toEqual([]);
    expect(await handlers['start-log-stream']()).toEqual({ success: false });
    expect(await handlers['stop-log-stream']()).toEqual({ success: false });
    expect(await handlers['wipe-local-data']()).toEqual({ success: false, error: 'busy-app' });
    expect(await handlers['get-auto-claim-status']()).toEqual({ success: false, error: 'Action unavailable' });
    expect(await handlers['get-member-challenges']()).toEqual({
        success: false,
        error: 'Could not list challenges',
        items: [],
    });
    expect(await handlers['get-open-chosen-annotations'](null, ['1'])).toEqual({
        success: false,
        error: 'Action unavailable',
    });
    expect(await handlers['get-auto-join-active']()).toEqual({ success: false, active: false });
    expect(await handlers['join-challenge'](null, '1')).toEqual({ success: false, error: 'Action unavailable' });
    expect(await handlers['forget-unconfirmed-payment'](null, '1')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
    expect(await handlers['submit-picked-photos'](null, '1', ['2'])).toEqual({
        success: false,
        error: 'not-available',
    });
    expect(await handlers['fill-exposure'](null, '1', true)).toEqual({
        success: false,
        outcome: 'not-available',
        error: 'not-available',
    });
    expect(await handlers['key-unlock-boost'](null, '1', true)).toEqual({
        success: false,
        outcome: 'not-available',
        error: 'not-available',
    });
    expect(await handlers['get-photo-stats'](null, '1')).toEqual({ success: false, error: 'Action unavailable' });
    expect(await handlers['fill-challenge-now'](null, '1', 'one')).toEqual({
        success: false,
        error: 'Action unavailable',
    });
    expect(await handlers['suggest-photos'](null, '1')).toEqual({ success: false, error: 'suggest-busy' });
    expect(await handlers['get-active-challenges']()).toEqual({ challenges: [], fetchFailed: true });
    expect(await handlers['get-bankroll']()).toEqual({
        success: false,
        error: 'Could not read your balance right now',
    });
});

test('forwards manual actions and aborts only on explicit cancellation', async () => {
    const { handlers, actions, runCycle, operation } = await setup();
    operation.cycle = new AbortController();
    expect(handlers['set-cancel-voting'](null, false)).toBe(false);
    expect(operation.cycle.signal.aborted).toBe(false);
    expect(handlers['set-cancel-voting'](null, true)).toBe(true);
    expect(operation.cycle.signal.aborted).toBe(true);
    expect(await handlers['wipe-local-data']()).toEqual({ success: false, error: 'busy-pass' });
    await handlers['run-voting-cycle'](null, 'full');
    await handlers['run-voting-cycle-for-challenge'](null, '1');
    expect(runCycle).toHaveBeenNthCalledWith(1, 'full');
    expect(runCycle).toHaveBeenNthCalledWith(2, 'full', '1');
    expect(handlers['run-voting-cycle-for-challenge'](null, invalid({}))).toEqual({
        success: false,
        error: 'Action unavailable',
    });
    await handlers['vote-on-challenge'](null, '1');
    await handlers['vote-on-challenge-manual'](null, 2);
    await handlers['vote-all-challenges-manual']();
    expect(actions.voteManually.mock.calls).toEqual([['1'], [2], []]);
    expect(handlers['vote-on-challenge'](null, invalid({}))).toEqual({ success: false, error: 'Action unavailable' });
    expect(handlers['vote-on-challenge-manual'](null, invalid({}))).toEqual({
        success: false,
        error: 'Action unavailable',
    });
    await handlers['apply-boost-to-entry'](null, '1', '2');
    await handlers['apply-turbo-to-entry'](null, '1', '2');
    await handlers['play-auto-turbo'](null, '1');
    expect(actions.photoAction.mock.calls).toEqual([
        ['boost', '1', '2'],
        ['turbo', '1', '2'],
    ]);
    expect(actions.playTurbo).toHaveBeenCalledWith('1');
});

const lease = invalid<Parameters<Parameters<AppRuntimeContext['withLease']>[0]>[0]>({});
const withLease: AppRuntimeContext['withLease'] = async (run) => run(lease);

afterEach(() => {
    localStorage.clear();
    jest.clearAllMocks();
});

test('joins and forgets a synthetic challenge with a lease', async () => {
    const { handlers } = await setup({ withLease, isAccountReady: () => true });
    jest.mocked(joinChallengeSingle).mockResolvedValue(invalid({ status: 'joined' }));
    await expect(handlers['join-challenge'](null, '123', true, 5)).resolves.toEqual({
        status: 'joined',
        success: true,
    });
    expect(joinChallengeSingle).toHaveBeenCalledWith('123', '', expect.anything(), {
        spendCoins: true,
        expectedCost: 5,
    });
    jest.mocked(joinChallengeSingle).mockResolvedValue(invalid({ status: 'skipped' }));
    await expect(handlers['join-challenge'](null, 123, true)).resolves.toEqual({ status: 'skipped', success: false });
    expect(joinChallengeSingle).toHaveBeenLastCalledWith(123, '', expect.anything(), {
        spendCoins: false,
        expectedCost: undefined,
    });
    jest.mocked(createGuardedPageJoin).mockImplementationOnce(
        async (_doc, _angular, _account, _lease, _ready, uncertain) => {
            uncertain();
            return invalid({});
        },
    );
    await expect(handlers['join-challenge'](null, '123')).resolves.toEqual({
        status: 'skipped',
        success: false,
        error: 'Action outcome uncertain',
    });
    jest.mocked(forgetUnconfirmedPayment).mockResolvedValueOnce(invalid({ status: 'forgotten' }));
    await expect(handlers['forget-unconfirmed-payment'](null, '123')).resolves.toEqual({
        success: true,
        status: 'forgotten',
    });
    jest.mocked(forgetUnconfirmedPayment).mockResolvedValueOnce(invalid({ status: 'missing' }));
    await expect(handlers['forget-unconfirmed-payment'](null, '123')).resolves.toEqual({
        success: false,
        status: 'missing',
        error: 'missing',
    });
});

test('forwards leased photo and currency operations', async () => {
    const { handlers } = await setup({ withLease, isAccountReady: () => true });
    jest.mocked(submitPagePickedPhotos).mockResolvedValue(invalid({ success: true }));
    jest.mocked(dispatchPageCurrencyAction).mockResolvedValue(invalid({ success: true, outcome: 'ok' }));
    await expect(handlers['submit-picked-photos'](null, '1', ['2'])).resolves.toEqual({ success: true });
    expect(submitPagePickedPhotos).toHaveBeenCalledWith(expect.anything(), lease, expect.any(Function), '1', ['2']);
    await expect(handlers['fill-exposure'](null, '1', true)).resolves.toEqual({ success: true, outcome: 'ok' });
    await expect(handlers['key-unlock-boost'](null, '1', false)).resolves.toEqual({ success: true, outcome: 'ok' });
    expect(dispatchPageCurrencyAction).toHaveBeenNthCalledWith(
        1,
        lease,
        document,
        expect.anything(),
        'synthetic',
        '1',
        'fill',
        true,
    );
    expect(dispatchPageCurrencyAction).toHaveBeenNthCalledWith(
        2,
        lease,
        document,
        expect.anything(),
        'synthetic',
        '1',
        'key',
        false,
    );
});

test('returns a roster only after it is remembered', async () => {
    const rememberRoster = jest.fn(async () => true);
    const { handlers } = await setup({ withLease, isAccountReady: () => true, rememberRoster });
    jest.mocked(listPageChallenges).mockReturnValue(invalid([{ id: '1', row: {}, controller: {}, title: 'test' }]));
    await expect(handlers['get-active-challenges']()).resolves.toEqual({
        challenges: [{ id: '1', title: 'test' }],
        pruneUnsafe: true,
    });
    expect(rememberRoster).toHaveBeenCalledWith('active', ['1']);
    rememberRoster.mockResolvedValueOnce(false);
    await expect(handlers['get-active-challenges']()).resolves.toEqual({ challenges: [], fetchFailed: true });
    jest.mocked(listPageChallenges).mockReturnValueOnce(null);
    await expect(handlers['get-active-challenges']()).resolves.toEqual({ challenges: [], fetchFailed: true });
    jest.mocked(readPageBankroll).mockResolvedValue(invalid({ coins: 5 }));
    await expect(handlers['get-bankroll']()).resolves.toEqual({ success: true, coins: 5 });
});

test('deletes only when no action is pending and always resumes writes', async () => {
    const invalidate = jest.fn();
    const { handlers } = await setup({ withLease, isAccountReady: () => true, invalidate });
    localStorage.setItem('gurushots-bookmarklet:pending:synthetic', 'pending');
    await expect(handlers['wipe-local-data']()).resolves.toEqual({ success: false, error: 'busy-pass' });
    expect(discardPendingWrites).not.toHaveBeenCalled();
    localStorage.clear();
    await expect(handlers['wipe-local-data']()).resolves.toEqual({ success: true });
    expect(discardPendingWrites).toHaveBeenCalledTimes(1);
    expect(resumeWrites).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
    jest.mocked(discardPendingWrites).mockRejectedValueOnce(new Error('storage failed'));
    await expect(handlers['wipe-local-data']()).resolves.toEqual({
        success: false,
        error: 'Could not delete bookmarklet data',
    });
    expect(resumeWrites).toHaveBeenCalledTimes(2);
    expect(invalidate).toHaveBeenCalledTimes(2);
});

test('reads logs and records cycle outcomes under a lease', async () => {
    const recordLog = jest.fn();
    const logs = invalid<AppRuntimeContext['logs']>({
        handlers: {
            'get-log-backlog': async () => ['entry'],
            'start-log-stream': async () => ({ success: true }),
            'stop-log-stream': async () => ({ success: true }),
        },
    });
    const { handlers, runCycle, operation } = await setup({ withLease, recordLog, logs });
    await expect(handlers['get-log-backlog']()).resolves.toEqual(['entry']);
    await expect(handlers['start-log-stream']()).resolves.toEqual({ success: true });
    await expect(handlers['stop-log-stream']()).resolves.toEqual({ success: true });
    await handlers['run-voting-cycle'](null, 'full');
    expect(recordLog).toHaveBeenCalledWith('cycle-completed');
    runCycle.mockResolvedValueOnce({ success: false });
    await handlers['run-voting-cycle'](null, 'full');
    expect(recordLog).toHaveBeenCalledWith('cycle-failed');
    operation.cycle = new AbortController();
    await handlers['record-full-stop'](null);
    expect(operation.cycle.signal.aborted).toBe(true);
    expect(recordLog).toHaveBeenCalledWith('run-stopped');
});

test('refuses photo and library access after account readiness changes', async () => {
    const { handlers } = await setup({ withLease, isAccountReady: () => false });
    await expect(handlers['search-photo-tags'](null, 'forest')).resolves.toEqual({
        success: false,
        error: 'Action unavailable',
    });
    await expect(handlers['get-photo-stats'](null, [])).resolves.toEqual({
        success: false,
        error: 'Action unavailable',
    });
    await expect(handlers['get-library-photos'](null, invalid({}))).resolves.toEqual({
        success: false,
        error: 'library-read-failed',
    });
});

test('photo authorization requires the lease and account and supplies page operations', async () => {
    const ready = jest.fn(() => true);
    const confirm = jest.fn(() => true);
    const { handlers } = await setup({
        withLease,
        currentLease: () => lease,
        isAccountReady: ready,
        win: invalid({ confirm, localStorage }),
    });
    const authorize = jest.mocked(buildPhotoTools).mock.calls.at(-1)![0];
    const session = authorize('test');
    if (!session.ok) throw new Error('photo session unavailable');
    expect(await session.strategy.getMemberChallenges('', 'open')).toEqual([]);
    expect(await session.strategy.getMemberChallenges('', 'upcoming')).toEqual([]);
    expect(await session.strategy.getMemberChallenges('', invalid('closed'))).toBeNull();
    jest.mocked(dispatchPageSubmission).mockResolvedValue(invalid({ ok: true }));
    await session.strategy.submitToChallenge('1', ['2'], '');
    const options = jest.mocked(dispatchPageSubmission).mock.calls.at(-1)![4];
    expect(options?.confirm?.(invalid({ title: 'Test' }), 2)).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);
    ready.mockReturnValue(false);
    expect(authorize('test')).toEqual({ ok: false, response: { success: false, error: 'Action unavailable' } });
    await expect(handlers['wipe-local-data']()).resolves.toEqual({ success: false, error: 'Action unavailable' });
    await expect(handlers['get-active-challenges']()).resolves.toEqual({ challenges: [], fetchFailed: true });
});

test('reads tag suggestions and annotations while the account is ready', async () => {
    const searchTagAutocomplete = jest.fn(async () => []);
    const { handlers } = await setup({
        withLease,
        currentLease: () => lease,
        isAccountReady: () => true,
        currencyStrategy: invalid({ searchTagAutocomplete }),
    });
    await expect(handlers['search-photo-tags'](null, 'landscape')).resolves.toEqual({ success: true, tags: [] });
    expect(searchTagAutocomplete).toHaveBeenCalledWith('', 'landscape', 'synthetic');
    await expect(handlers['get-open-chosen-annotations'](null, [])).resolves.toEqual({
        success: true,
        annotations: {},
    });
});

test('runs leased reads and photo operations with a ready account', async () => {
    const { handlers } = await setup({ withLease, currentLease: () => lease, isAccountReady: () => true });
    await expect(handlers['get-member-challenges']()).resolves.toEqual({ success: true, items: [] });
    await expect(handlers['get-auto-claim-status']()).resolves.toMatchObject({ success: true });
    await expect(handlers['get-auto-join-active']()).resolves.toEqual({ success: true, active: false });
    await expect(handlers['get-library-photos'](null, invalid({}))).resolves.toEqual({ success: true });
    await expect(handlers['get-photo-stats'](null, [])).resolves.toMatchObject({ success: true });
    await handlers['fill-challenge-now'](null, '1', 'one');
    await handlers['suggest-photos'](null, '1');
});

test('join readiness follows uncertainty and forget uses its callback', async () => {
    jest.mocked(createGuardedPageJoin).mockImplementationOnce(
        async (_doc, _angular, _account, _lease, ready, uncertain) => {
            expect(ready()).toBe(true);
            uncertain();
            expect(ready()).toBe(false);
            return invalid({});
        },
    );
    jest.mocked(joinChallengeSingle).mockResolvedValue(invalid({ status: 'skipped' }));
    const { handlers } = await setup({ withLease, isAccountReady: () => true });
    await handlers['join-challenge'](null, '1');
    jest.mocked(createGuardedPageJoin).mockImplementationOnce(
        async (_doc, _angular, _account, _lease, _ready, uncertain) => {
            uncertain();
            return invalid({});
        },
    );
    jest.mocked(forgetUnconfirmedPayment).mockResolvedValue(invalid({ status: 'forgotten' }));
    await handlers['forget-unconfirmed-payment'](null, '1');
});

test('photo stats require an active lease even when the account is ready', async () => {
    const { handlers } = await setup({ withLease, currentLease: () => null, isAccountReady: () => true });
    await expect(handlers['get-photo-stats'](null, [])).resolves.toEqual({
        success: false,
        error: 'Action unavailable',
    });
});
