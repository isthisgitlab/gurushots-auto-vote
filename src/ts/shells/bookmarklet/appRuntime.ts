import { listPageChallenges, readPageAccount } from './pageAdapter';
import { createMutationDispatcher } from './run/dispatcher';
import { createPendingStorage } from './run/pending';
import { installBookmarkletPlatform } from './run/platform';
import { createPageRewards } from './pageRewards';
import { createRosterScopes } from './rosterScopes';
import { pendingMarker } from './run/reconcile';
import { createBookmarkletLogs } from './run/logs';
import { readPageDiscovery } from './pageDiscovery';
import { readActiveLimits } from './run/limits';
import type { ActiveLimits } from './run/limits';
import type { BookmarkletLogCode } from './run/logs';
import type { SiteAngular } from './pageAdapter';
import type { MutationLease } from './run/dispatcher';
import type { createBookmarkletBridge } from './bridge/renderer';
import type { AppRuntimeContext } from './appRuntimeContext';
import type { createVerifiedModelConfigurator } from '../../platforms/browser/verifiedModelAssets';

export async function createBookmarkletAppRuntime({
    win,
    doc,
    angular,
    model,
}: {
    win: Window;
    doc: Document;
    angular: SiteAngular;
    model?: ReturnType<typeof createVerifiedModelConfigurator>;
}) {
    const account = readPageAccount(doc, angular);
    if (!account || !win.crypto?.subtle || !win.navigator.locks) return null;
    const rewards = createPageRewards(doc, angular, account);
    const challenges = listPageChallenges(doc, angular, account);
    if (!challenges) return null;
    const digest = async (value: string) => {
        const bytes = await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
        return win
            .btoa(String.fromCharCode(...new Uint8Array(bytes)))
            .replaceAll('+', '-')
            .replaceAll('/', '_')
            .replaceAll('=', '');
    };
    const accountScope = await digest(`account:${account}`);
    let active = true;
    let lease: MutationLease | null = null;
    let tail: Promise<unknown> = Promise.resolve();
    const operation: AppRuntimeContext['operation'] = { cycle: null };
    let logs: ReturnType<typeof createBookmarkletLogs> | undefined;
    const events: { bridge?: ReturnType<typeof createBookmarkletBridge> } = {};
    const isAccountReady = () => active && readPageAccount(doc, angular) === account;
    const { scopes, rememberRoster } = await createRosterScopes(
        challenges.map(({ id }) => id),
        (id) => digest(`challenge:${account}:${id}`),
        isAccountReady,
    );
    const recordLog = (code: BookmarkletLogCode): void => {
        try {
            if (isAccountReady()) logs?.record(code);
        } catch {
            // A damaged or unavailable log must not start or stop a cycle.
        }
    };
    const dispatcher = createMutationDispatcher({
        locks: win.navigator.locks,
        pending: (scope) => createPendingStorage(win.localStorage, scope),
        accountScope: async (id) => (id === account ? accountScope : ''),
        readAccount: async () => (isAccountReady() ? account : null),
        canMutate: () => {
            const settings = require('../../core/settings') as typeof import('../../core/settings');
            const config = settings.loadSettings();
            return config.app.mock !== true && settings.getSettingsRecovery()?.blocking !== true;
        },
        onOutcome: (outcome) => recordLog(`mutation-${outcome}`),
    });
    const withLease = <T>(run: (current: MutationLease) => Promise<T>): Promise<T | null> => {
        const task = tail.then(async () => {
            if (!isAccountReady()) return null;
            return dispatcher.withAccountOwnership(account, async (current) => {
                if (!isAccountReady()) return null;
                lease = current;
                try {
                    return await run(current);
                } finally {
                    lease = null;
                }
            });
        });
        tail = task.catch(() => null);
        return task;
    };
    const ownsAccount = (scope: string) => isAccountReady() && lease?.ownsAccount(scope) === true;
    const initialized = await withLease(async () => {
        installBookmarkletPlatform(
            win.localStorage,
            { account: accountScope, challenges: scopes },
            {
                ownsAccount,
                isActive: () => active,
                configureTransformers: model?.configure,
                windows: {
                    broadcastSettingsChanged: (settings) => events.bridge?.emit('settings-changed', settings),
                    broadcastEvent: (channel, payload) => events.bridge?.emit(channel, payload),
                    afterWipe: () => {},
                },
            },
        );
        const settings = require('../../core/settings') as typeof import('../../core/settings');
        settings.loadSettings();
        if (settings.getSettingsRecovery()?.blocking) throw new Error('Settings unavailable');
        logs = createBookmarkletLogs((entry) => events.bridge?.emit('log-message', entry));
        return true;
    });
    if (!initialized) {
        active = false;
        return null;
    }
    let ready = false;
    try {
        const { createPageCurrencyStrategy } = await import('./bridge/currency');
        const currencyStrategy = createPageCurrencyStrategy(doc, angular, account);
        const { createBookmarkletSettingsHandlers } = await import('./bridge/settings');
        const shared = await import('../../core/ipc/settings.handlers');
        const scenarios = await import('../../core/ipc/scenarios.handlers');
        const computations = await import('../../core/ipc/computations.handlers');
        const settingsHandlers = await createBookmarkletSettingsHandlers(
            {
                ...shared.buildHandlers(),
                ...computations.buildHandlers(),
                ...scenarios.buildHandlers(() =>
                    isAccountReady()
                        ? {
                              ok: true,
                              token: '',
                              strategy: {
                                  getActiveChallenges: currencyStrategy.getActiveChallenges,
                                  getBankroll: currencyStrategy.getBankroll,
                                  getMemberChallenges: (_token, filter = 'open') =>
                                      readPageDiscovery(doc, angular, account, filter),
                                  getMyCompletedChallenges: (_token, start = 0, limit = 20) =>
                                      rewards.readCompletedChallenges(start, limit),
                              },
                          }
                        : { ok: false, response: { success: false, error: 'Action unavailable' } },
                ),
            },
            withLease,
            async () => {},
        );
        const findChallenge = (id?: string | number | null) => {
            if (!isAccountReady()) return null;
            if (id == null) return listPageChallenges(doc, angular, account)?.[0] ?? null;
            if ((typeof id !== 'string' && typeof id !== 'number') || String(id).length === 0) return null;
            return listPageChallenges(doc, angular, account)?.find((item) => item.id === String(id)) ?? null;
        };
        const libraryDeps = { doc, angular, accountId: account, findChallenge, isReady: isAccountReady };
        const context: AppRuntimeContext = {
            win,
            doc,
            angular,
            account,
            accountScope,
            model,
            operation,
            logs,
            rewards,
            currencyStrategy,
            libraryDeps,
            findChallenge,
            isAccountReady,
            rememberRoster,
            recordLog,
            withLease,
            currentLease: () => lease,
            invalidate: () => {
                active = false;
            },
        };
        const { createAppManualActions } = await import('./appManualActions');
        const { createAppCycle } = await import('./appCycle');
        const { createAppRuntimeHandlers } = await import('./appRuntimeHandlers');
        const actions = createAppManualActions(context);
        const handlers = await createAppRuntimeHandlers(
            context,
            settingsHandlers,
            actions,
            createAppCycle(context, actions),
        );
        const { createBookmarkletBridge: createBridge } = await import('./bridge/renderer');
        const runtimeBridge = createBridge(handlers);
        events.bridge = runtimeBridge;
        const pending = createPendingStorage(win.localStorage, accountScope);
        const hasPendingAction = () => {
            try {
                return isAccountReady() && pending.getItem(pendingMarker) !== null;
            } catch {
                return false;
            }
        };
        const { allInvokeChannels } = await import('../../core/ipc/manifest');
        ready = true;
        return {
            api: runtimeBridge.api,
            isAccountReady,
            recordCadenceDelay: async () => {
                await withLease(async () => recordLog('cycle-delayed'));
            },
            confirmStart: async (confirm: (limits: ActiveLimits) => boolean) =>
                (await withLease(async () => {
                    if (pending.getItem(pendingMarker) !== null) return false;
                    const current = listPageChallenges(doc, angular, account);
                    if (!current) return false;
                    const ids = current.map(({ id }) => id);
                    if (!(await rememberRoster('active', ids))) return false;
                    const settings = await import('../../core/settings');
                    const activeIds = ids.length ? ids : [null];
                    const limits = readActiveLimits(settings, activeIds);
                    if (!isAccountReady() || !confirm(limits) || !isAccountReady()) return false;
                    const latest = listPageChallenges(doc, angular, account);
                    return Boolean(
                        latest &&
                        latest.length === current.length &&
                        latest.every(
                            (challenge, index) =>
                                challenge.row === current[index].row && challenge.id === current[index].id,
                        ) &&
                        JSON.stringify(limits) === JSON.stringify(readActiveLimits(settings, activeIds)),
                    );
                })) === true,
            hasPendingAction,
            reconcileAction: async (confirm: () => boolean) =>
                (await withLease(async () => {
                    if (!hasPendingAction() || !confirm() || !hasPendingAction()) return false;
                    pending.removeItem(pendingMarker);
                    return pending.getItem(pendingMarker) === null;
                })) === true,
            unavailableChannels: allInvokeChannels().filter((channel) => !Object.hasOwn(handlers, channel)),
            dispose: async () => {
                active = false;
                operation.cycle?.abort();
                runtimeBridge.dispose();
                await tail;
                model?.dispose();
            },
        };
    } finally {
        if (!ready) {
            active = false;
            model?.dispose();
        }
    }
}
