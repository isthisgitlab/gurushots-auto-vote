/** @jest-environment @happy-dom/jest-environment */
import { createBookmarkletAppRuntime } from '../../src/ts/shells/bookmarklet/appRuntime';
import { listPageChallenges, readPageAccount } from '../../src/ts/shells/bookmarklet/pageAdapter';
import { readActiveLimits } from '../../src/ts/shells/bookmarklet/run/limits';
import { createAppRuntimeHandlers } from '../../src/ts/shells/bookmarklet/appRuntimeHandlers';
import type { AppRuntimeContext } from '../../src/ts/shells/bookmarklet/appRuntimeContext';
import { invalid } from '../helpers/invalid';
import { buildHandlers as buildScenarios } from '../../src/ts/core/ipc/scenarios.handlers';
import { getSettingsRecovery } from '../../src/ts/core/settings';
import { installBookmarkletPlatform } from '../../src/ts/shells/bookmarklet/run/platform';
import { createRosterScopes } from '../../src/ts/shells/bookmarklet/rosterScopes';
import { createBookmarkletLogs } from '../../src/ts/shells/bookmarklet/run/logs';
import { createMutationDispatcher } from '../../src/ts/shells/bookmarklet/run/dispatcher';

jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({
    readPageAccount: jest.fn(),
    listPageChallenges: jest.fn(),
}));
jest.mock('../../src/ts/shells/bookmarklet/run/dispatcher', () => ({
    createMutationDispatcher: jest.fn(() => ({
        withAccountOwnership: async (_account: string, run: (lease: object) => Promise<object>) =>
            run({ ownsAccount: () => true }),
    })),
}));
jest.mock('../../src/ts/shells/bookmarklet/run/platform', () => ({ installBookmarkletPlatform: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pageRewards', () => ({
    createPageRewards: () => ({ readCompletedChallenges: jest.fn(async () => []) }),
}));
jest.mock('../../src/ts/shells/bookmarklet/rosterScopes', () => ({
    createRosterScopes: jest.fn(async () => ({ scopes: [], rememberRoster: async () => true })),
}));
jest.mock('../../src/ts/shells/bookmarklet/run/logs', () => ({
    createBookmarkletLogs: jest.fn(() => ({ record: jest.fn() })),
}));
jest.mock('../../src/ts/shells/bookmarklet/run/limits', () => ({ readActiveLimits: jest.fn() }));
jest.mock('../../src/ts/core/settings', () => ({
    loadSettings: () => ({ app: { mock: false } }),
    getSettingsRecovery: jest.fn(() => null),
}));
jest.mock('../../src/ts/shells/bookmarklet/bridge/currency', () => ({ createPageCurrencyStrategy: () => ({}) }));
jest.mock('../../src/ts/shells/bookmarklet/bridge/settings', () => ({
    createBookmarkletSettingsHandlers: async () => ({}),
}));
jest.mock('../../src/ts/core/ipc/settings.handlers', () => ({ buildHandlers: () => ({}) }));
jest.mock('../../src/ts/core/ipc/scenarios.handlers', () => ({ buildHandlers: jest.fn(() => ({})) }));
jest.mock('../../src/ts/shells/bookmarklet/pageDiscovery', () => ({ readPageDiscovery: jest.fn(async () => []) }));
jest.mock('../../src/ts/core/ipc/computations.handlers', () => ({ buildHandlers: () => ({}) }));
jest.mock('../../src/ts/shells/bookmarklet/appManualActions', () => ({ createAppManualActions: () => ({}) }));
jest.mock('../../src/ts/shells/bookmarklet/appCycle', () => ({ createAppCycle: () => jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/appRuntimeHandlers', () => ({
    createAppRuntimeHandlers: jest.fn(async () => ({})),
}));
jest.mock('../../src/ts/shells/bookmarklet/bridge/renderer', () => ({
    createBookmarkletBridge: () => ({ api: {}, emit: jest.fn(), dispose: jest.fn() }),
}));

const row = { id: '1', row: {}, controller: {} };
const win = invalid<Window>({
    crypto: { subtle: { digest: async () => new Uint8Array(32).buffer } },
    navigator: { locks: {} },
    btoa: (value: string) => window.btoa(value),
    localStorage,
});
const options: Parameters<typeof createBookmarkletAppRuntime>[0] = { win, doc: document, angular: invalid({}) };

beforeEach(() => {
    localStorage.clear();
    jest.mocked(readPageAccount).mockReturnValue('synthetic');
    jest.mocked(listPageChallenges).mockReturnValue(invalid([row]));
    jest.mocked(readActiveLimits).mockReturnValue(invalid({ limit: 1 }));
});
afterEach(() => jest.clearAllMocks());

test('requires an account, browser capabilities and a readable roster', async () => {
    jest.mocked(readPageAccount).mockReturnValueOnce(null);
    await expect(createBookmarkletAppRuntime(options)).resolves.toBeNull();
    await expect(createBookmarkletAppRuntime({ ...options, win: invalid({ crypto: {} }) })).resolves.toBeNull();
    jest.mocked(listPageChallenges).mockReturnValueOnce(null);
    await expect(createBookmarkletAppRuntime(options)).resolves.toBeNull();
});

test('confirms a stable roster and reconciles a pending action', async () => {
    const runtime = await createBookmarkletAppRuntime(options);
    expect(runtime).not.toBeNull();
    if (!runtime) throw new Error('runtime unavailable');
    const context: AppRuntimeContext = jest.mocked(createAppRuntimeHandlers).mock.calls[0][0];
    expect(context.findChallenge()).toEqual(row);
    expect(context.findChallenge('1')).toEqual(row);
    expect(context.findChallenge('')).toBeNull();
    expect(context.findChallenge('2')).toBeNull();
    expect(context.findChallenge(1)).toEqual(row);
    expect(context.findChallenge(invalid({}))).toBeNull();
    jest.mocked(listPageChallenges).mockReturnValueOnce(null);
    expect(context.findChallenge('1')).toBeNull();
    await expect(runtime.confirmStart(() => true)).resolves.toBe(true);
    await expect(runtime.confirmStart(() => false)).resolves.toBe(false);
    await expect(
        runtime.confirmStart(() => {
            jest.mocked(listPageChallenges).mockReturnValueOnce(invalid([{ ...row, row: {} }]));
            return true;
        }),
    ).resolves.toBe(false);
    const pendingKey = `gurushots-bookmarklet:pending:${'A'.repeat(43)}`;
    localStorage.setItem(pendingKey, 'pending');
    expect(runtime.hasPendingAction()).toBe(true);
    await expect(runtime.confirmStart(() => true)).resolves.toBe(false);
    await expect(runtime.reconcileAction(() => false)).resolves.toBe(false);
    await expect(runtime.reconcileAction(() => true)).resolves.toBe(true);
    expect(runtime.hasPendingAction()).toBe(false);
    await runtime.recordCadenceDelay();
    const logs = invalid<ReturnType<typeof createBookmarkletLogs>>(
        jest.mocked(createBookmarkletLogs).mock.results.at(-1)?.value,
    );
    expect(logs.record).toHaveBeenCalledWith('cycle-delayed');
    await runtime.dispose();
    expect(runtime.isAccountReady()).toBe(false);
    expect(context.findChallenge()).toBeNull();
});

test('handles initialization failure and exposes account ownership callbacks', async () => {
    jest.mocked(createMutationDispatcher).mockReturnValueOnce(invalid({ withAccountOwnership: async () => null }));
    await expect(createBookmarkletAppRuntime(options)).resolves.toBeNull();
    const callbacks = jest.mocked(createMutationDispatcher).mock.calls.at(-1)![0];
    await expect(callbacks.accountScope('other')).resolves.toBe('');
    const runtime = await createBookmarkletAppRuntime(options);
    if (!runtime) throw new Error('runtime unavailable');
    const context = jest.mocked(createAppRuntimeHandlers).mock.calls.at(-1)![0];
    expect(context.currentLease()).toBeNull();
    await context.withLease(async () => {
        expect(context.currentLease()).not.toBeNull();
    });
    jest.mocked(listPageChallenges).mockReturnValueOnce(null);
    await expect(runtime.confirmStart(() => true)).resolves.toBe(false);
    jest.mocked(listPageChallenges).mockReturnValue(invalid([]));
    await expect(runtime.confirmStart(() => true)).resolves.toBe(true);
    expect(readActiveLimits).toHaveBeenLastCalledWith(expect.anything(), [null]);
    const storage = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('unavailable');
    });
    expect(runtime.hasPendingAction()).toBe(false);
    storage.mockRestore();
    await runtime.dispose();
});

test('disposes the model if handler initialization fails', async () => {
    const dispose = jest.fn();
    const model = invalid<NonNullable<Parameters<typeof createBookmarkletAppRuntime>[0]['model']>>({ dispose });
    jest.mocked(createAppRuntimeHandlers).mockRejectedValueOnce(new Error('handler failure'));
    await expect(createBookmarkletAppRuntime({ ...options, model })).rejects.toThrow('handler failure');
    expect(dispose).toHaveBeenCalledTimes(1);
});

test('scenario callbacks use the active account and page data', async () => {
    const runtime = await createBookmarkletAppRuntime(options);
    if (!runtime) throw new Error('runtime unavailable');
    const authorize = jest.mocked(buildScenarios).mock.calls.at(-1)![0]!;
    const session = await authorize('test');
    if (!session.ok) throw new Error('scenario unavailable');
    await expect(session.strategy.getMemberChallenges('', 'open')).resolves.toEqual([]);
    await expect(session.strategy.getMemberChallenges('')).resolves.toEqual([]);
    await expect(session.strategy.getMyCompletedChallenges('')).resolves.toEqual([]);
    await expect(session.strategy.getMyCompletedChallenges('', 1, 2)).resolves.toEqual([]);
    const platformOptions = jest.mocked(installBookmarkletPlatform).mock.calls.at(-1)![2];
    platformOptions?.windows?.afterWipe?.();
    await runtime.dispose();
    expect(await authorize('test')).toEqual({ ok: false, response: { success: false, error: 'Action unavailable' } });
});

test('handles a failed lease, changed account, recovery and roster changes', async () => {
    jest.mocked(getSettingsRecovery).mockReturnValueOnce(invalid({ blocking: true }));
    await expect(createBookmarkletAppRuntime(options)).rejects.toThrow('Settings unavailable');
    const rememberRoster = jest.fn(async () => false);
    jest.mocked(createRosterScopes).mockResolvedValueOnce(invalid({ scopes: [], rememberRoster }));
    const runtime = await createBookmarkletAppRuntime(options);
    if (!runtime) throw new Error('runtime unavailable');
    const context = jest.mocked(createAppRuntimeHandlers).mock.calls.at(-1)![0];
    await expect(runtime.confirmStart(() => true)).resolves.toBe(false);
    jest.mocked(listPageChallenges).mockReturnValue(null);
    expect(context.findChallenge()).toBeNull();
    expect(context.findChallenge(invalid({}))).toBeNull();
    await expect(
        context.withLease(async () => {
            throw new Error('lease failure');
        }),
    ).rejects.toThrow('lease failure');
    jest.mocked(readPageAccount).mockReturnValueOnce('synthetic').mockReturnValueOnce('different');
    await expect(context.withLease(async () => true)).resolves.toBeNull();
    await runtime.dispose();
});

test('treats inaccessible pending storage as unavailable', async () => {
    const getItem = jest.fn(() => {
        throw new Error('storage unavailable');
    });
    const scopedWindow = invalid<Window>({ ...win, localStorage: { getItem } });
    const runtime = await createBookmarkletAppRuntime({ ...options, win: scopedWindow });
    if (!runtime) throw new Error('runtime unavailable');
    expect(runtime.hasPendingAction()).toBe(false);
    expect(getItem).toHaveBeenCalledTimes(1);
    await runtime.dispose();
});
