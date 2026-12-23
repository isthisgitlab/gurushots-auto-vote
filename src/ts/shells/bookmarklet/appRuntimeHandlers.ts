import { isIdArg } from '../../core/ipc/isIdArg';
import { listPageChallenges } from './pageAdapter';
import { readPageDiscovery } from './pageDiscovery';
import { readPageBankroll } from './pageBankroll';
import { createGuardedPageJoin } from './bridge/join';
import { createBookmarkletLibraryHandlers, dispatchPageSubmission, submitPagePickedPhotos } from './bridge/library';
import { dispatchPageCurrencyAction } from './bridge/currency';
import { removeBookmarkletAccountData } from './run/storage';
import { createPendingStorage } from './run/pending';
import { pendingMarker } from './run/reconcile';
import type { AppRuntimeContext } from './appRuntimeContext';
import type { createAppManualActions } from './appManualActions';
import type { createAppCycle } from './appCycle';
import type { BookmarkletSettingsHandlers } from './bridge/settings';

async function createPhotoRoutes(context: AppRuntimeContext) {
    const { win, doc, angular, account, isAccountReady, withLease, currentLease, currencyStrategy, libraryDeps } =
        context;
    const { buildPhotoTools } = await import('../../core/ipc/actions/entries');
    const { createSearchPhotoTags } = await import('../../core/ipc/actions/library');
    const { createGetPhotoStats } = await import('../../core/ipc/actions/photoStats');
    const photoTags = createSearchPhotoTags(() =>
        isAccountReady()
            ? {
                  ok: true,
                  read: (term) => withLease(async () => currencyStrategy.searchTagAutocomplete('', term, account)),
              }
            : { ok: false, response: { success: false, error: 'Action unavailable' } },
    );
    const photoStats = createGetPhotoStats(() =>
        isAccountReady() && currentLease()
            ? {
                  ok: true,
                  token: '',
                  persist: true,
                  getImageData: currencyStrategy.getImageData,
              }
            : { ok: false, response: { success: false, error: 'Action unavailable' } },
    );
    const photoTools = buildPhotoTools(() => {
        const current = currentLease();
        if (!current || !isAccountReady())
            return { ok: false, response: { success: false, error: 'Action unavailable' } };
        return {
            ok: true,
            token: '',
            strategy: {
                ...currencyStrategy,
                getMemberChallenges: async (_token, filter) =>
                    filter === 'open' || filter === 'upcoming'
                        ? readPageDiscovery(doc, angular, account, filter)
                        : null,
                submitToChallenge: (id, ids) =>
                    dispatchPageSubmission(libraryDeps, current, id, ids, {
                        confirm: (target, count) =>
                            win.confirm(`${target.title}: ${count}\nIesniegt foto? / Submit photos?`),
                    }),
            },
        };
    });
    return {
        'search-photo-tags': photoTags,
        'get-photo-stats': async (...args: Parameters<typeof photoStats>) =>
            (await withLease(() => photoStats(...args))) ?? { success: false as const, error: 'Action unavailable' },
        'fill-challenge-now': async (...args: Parameters<(typeof photoTools)['fill-challenge-now']>) =>
            (await withLease(() => photoTools['fill-challenge-now'](...args))) ?? {
                success: false as const,
                error: 'Action unavailable',
            },
        'suggest-photos': async (...args: Parameters<(typeof photoTools)['suggest-photos']>) =>
            (await withLease(() => photoTools['suggest-photos'](...args))) ?? {
                success: false as const,
                error: 'suggest-busy',
            },
    };
}

export async function createAppRuntimeHandlers(
    context: AppRuntimeContext,
    settingsHandlers: BookmarkletSettingsHandlers,
    { photoAction, playTurbo, voteManually }: ReturnType<typeof createAppManualActions>,
    runCycle: ReturnType<typeof createAppCycle>,
) {
    const {
        win,
        doc,
        angular,
        account,
        accountScope,
        operation,
        isAccountReady,
        rememberRoster,
        recordLog,
        withLease,
        currencyStrategy,
        libraryDeps,
        logs,
        invalidate,
    } = context;
    const library = createBookmarkletLibraryHandlers(libraryDeps);
    const { getPageDiscovery } = await import('./bridge/discovery');
    const { annotateOpenIds, MAX_ANNOTATED_IDS } = await import('../../core/ipc/actions/chosenAnnotations');
    const { getAutoClaimStatus } = await import('../../core/services/autoClaim');
    const { joinChallengeSingle, forgetUnconfirmedPayment, isAutoJoinActive } =
        await import('../../core/services/joinChallenges');
    const { createBookmarkletSwapHandlers } = await import('./bridge/swap');
    const swapHandlers = await createBookmarkletSwapHandlers(currencyStrategy, withLease, isAccountReady);
    const photoHandlers = await createPhotoRoutes(context);
    return {
        ...settingsHandlers,
        ...swapHandlers,
        ...photoHandlers,
        'get-log-backlog': async () => (await withLease(async () => logs?.handlers['get-log-backlog']())) ?? [],
        'start-log-stream': async () =>
            (await withLease(async () => logs?.handlers['start-log-stream']())) ?? { success: false as const },
        'stop-log-stream': async () =>
            (await withLease(async () => logs?.handlers['stop-log-stream']())) ?? { success: false as const },
        'wipe-local-data': async () => {
            if (operation.cycle) return { success: false as const, error: 'busy-pass' };
            return (
                (await withLease(async () => {
                    if (
                        operation.cycle ||
                        createPendingStorage(win.localStorage, accountScope).getItem(pendingMarker) !== null
                    )
                        return { success: false as const, error: 'busy-pass' };
                    const { discardPendingWrites, resumeWrites } = await import('../../core/settings/storage');
                    const { clearLibraryCache } = await import('../../core/services/libraryCache');
                    try {
                        await discardPendingWrites();
                        if (!isAccountReady()) return { success: false as const, error: 'Action unavailable' };
                        removeBookmarkletAccountData(win.localStorage, accountScope);
                        clearLibraryCache();
                        return { success: true as const };
                    } catch {
                        return { success: false as const, error: 'Could not delete bookmarklet data' };
                    } finally {
                        invalidate();
                        resumeWrites();
                    }
                })) ?? { success: false as const, error: 'busy-app' }
            );
        },
        'get-auto-claim-status': async () =>
            (await withLease(async () => ({ success: true as const, ...getAutoClaimStatus() }))) ?? {
                success: false as const,
                error: 'Action unavailable',
            },
        'get-member-challenges': async () =>
            (await withLease(() => getPageDiscovery(doc, angular, account, rememberRoster))) ?? {
                success: false as const,
                error: 'Could not list challenges',
                items: [],
            },
        'get-open-chosen-annotations': async (_event: unknown, ids: Array<string | number>) => {
            if (!Array.isArray(ids) || ids.length > MAX_ANNOTATED_IDS || !ids.every(isIdArg))
                return { success: false as const, error: 'invalid-args' };
            return (
                (await withLease(async () => ({
                    success: true as const,
                    annotations: await annotateOpenIds(ids),
                }))) ?? { success: false as const, error: 'Action unavailable' }
            );
        },
        'get-auto-join-active': async () =>
            (await withLease(async () => ({ success: true as const, active: isAutoJoinActive() }))) ?? {
                success: false as const,
                active: false,
            },
        'join-challenge': async (_event: unknown, id: string | number, spendCoins?: boolean, expectedCost?: number) => {
            if (
                !isIdArg(id) ||
                (expectedCost !== undefined &&
                    (typeof expectedCost !== 'number' || !Number.isFinite(expectedCost) || expectedCost < 0))
            )
                return { success: false as const, error: 'invalid-args' };
            return (
                (await withLease(async (current) => {
                    let uncertain = false;
                    const deps = await createGuardedPageJoin(
                        doc,
                        angular,
                        account,
                        current,
                        () => isAccountReady() && !uncertain,
                        () => {
                            uncertain = true;
                        },
                        rememberRoster,
                    );
                    const result = await joinChallengeSingle(id, '', deps, {
                        spendCoins: spendCoins === true && expectedCost !== undefined,
                        expectedCost,
                    });
                    if (uncertain) return { ...result, success: false as const, error: 'Action outcome uncertain' };
                    return { ...result, success: result.status === 'joined' };
                })) ?? { success: false as const, error: 'Action unavailable' }
            );
        },
        'forget-unconfirmed-payment': async (_event: unknown, id: string | number) => {
            if (!isIdArg(id) || !/^\d+$/.test(String(id))) return { success: false as const, error: 'invalid-args' };
            return (
                (await withLease(async (current) => {
                    const deps = await createGuardedPageJoin(doc, angular, account, current, isAccountReady, () => {});
                    const { status } = await forgetUnconfirmedPayment(id, '', deps);
                    return status === 'forgotten'
                        ? { success: true as const, status }
                        : { success: false as const, status, error: status };
                })) ?? { success: false as const, error: 'Action unavailable' }
            );
        },
        'get-library-photos': async (...args: Parameters<(typeof library)['get-library-photos']>) => {
            const result = await library['get-library-photos'](...args);
            return isAccountReady() ? result : { success: false as const, error: 'library-read-failed' };
        },
        'submit-picked-photos': async (_event: unknown, id: string | number, ids: string[]) =>
            (await withLease(async (lease) =>
                submitPagePickedPhotos(
                    libraryDeps,
                    lease,
                    (target, count) => win.confirm(`${target.title}: ${count}\nIesniegt foto? / Submit photos?`),
                    id,
                    ids,
                ),
            )) ?? { success: false as const, error: 'not-available' },
        'record-full-stop': async (_event: unknown, ...args: never[]) => {
            operation.cycle?.abort();
            const result = await settingsHandlers['record-full-stop']?.(null, ...args);
            await withLease(async () => recordLog('run-stopped'));
            return result;
        },
        'run-voting-cycle': async (_event: unknown, mode?: string) => {
            const result = await runCycle(mode);
            await withLease(async () => recordLog(result.success ? 'cycle-completed' : 'cycle-failed'));
            return result;
        },
        'run-voting-cycle-for-challenge': (_event: unknown, id: string | number) =>
            typeof id === 'string' || typeof id === 'number'
                ? runCycle('full', id)
                : { success: false as const, error: 'Action unavailable' },
        'vote-on-challenge': (_event: unknown, id: string | number) =>
            typeof id === 'string' || typeof id === 'number'
                ? voteManually(id)
                : { success: false as const, error: 'Action unavailable' },
        'vote-on-challenge-manual': (_event: unknown, id: string | number) =>
            typeof id === 'string' || typeof id === 'number'
                ? voteManually(id)
                : { success: false as const, error: 'Action unavailable' },
        'vote-all-challenges-manual': () => voteManually(),
        'set-cancel-voting': (_event: unknown, cancel: boolean) => {
            if (cancel === true) operation.cycle?.abort();
            return cancel === true;
        },
        'apply-boost-to-entry': (_event: unknown, challengeId: string | number, imageId: string) =>
            photoAction('boost', challengeId, imageId),
        'apply-turbo-to-entry': (_event: unknown, challengeId: string | number, imageId: string) =>
            photoAction('turbo', challengeId, imageId),
        'play-auto-turbo': (_event: unknown, challengeId: string | number) => playTurbo(challengeId),
        'fill-exposure': async (_event: unknown, id: string | number, confirmed: boolean) =>
            (await withLease(async (lease) =>
                dispatchPageCurrencyAction(lease, doc, angular, account, id, 'fill', confirmed),
            )) ?? { success: false as const, outcome: 'not-available', error: 'not-available' },
        'key-unlock-boost': async (_event: unknown, id: string | number, confirmed: boolean) =>
            (await withLease(async (lease) =>
                dispatchPageCurrencyAction(lease, doc, angular, account, id, 'key', confirmed),
            )) ?? { success: false as const, outcome: 'not-available', error: 'not-available' },
        'get-bankroll': async () => {
            const balance = isAccountReady() ? await readPageBankroll(doc, angular, account) : null;
            return balance && isAccountReady()
                ? { success: true as const, ...balance }
                : { success: false as const, error: 'Could not read your balance right now' };
        },
        'get-active-challenges': async () =>
            (await withLease(async () => {
                const current = isAccountReady() ? listPageChallenges(doc, angular, account) : null;
                if (!current) return { challenges: [], fetchFailed: true };
                if (
                    !(await rememberRoster(
                        'active',
                        current.map(({ id }) => id),
                    ))
                )
                    return { challenges: [], fetchFailed: true };
                const results = current.map(({ row: _row, controller: _controller, ...challenge }) => challenge);
                // A page roster can omit challenges that GuruShots has not rendered.
                return { challenges: results, pruneUnsafe: true };
            })) ?? { challenges: [], fetchFailed: true },
    };
}
