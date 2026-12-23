import { listPageChallenges, readPageAccount } from '../pageAdapter';
import { isIdArg } from '../../../core/ipc/isIdArg';
import { readPageBankroll } from '../pageBankroll';
import { preparePageCurrencyAction } from '../pageCurrencyActions';
import { createPageLibraryStrategy } from '../pageLibraryStrategy';
import { preparePageLibraryAction } from '../pageLibrary';
import type { CurrencyStrategy } from '../../../core/services/currencyActions';
import type { ActionResult } from '../../../core/types/gurushots';
import type { PhotoActionOutcome } from '../pagePhotoActions';
import type { SiteAngular } from '../pageAdapter';
import type { MutationLease } from '../run/dispatcher';

export function createPageCurrencyStrategy(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
): CurrencyStrategy & ReturnType<typeof createPageLibraryStrategy> {
    const findChallenge = (id: string | number) =>
        listPageChallenges(doc, angular, accountId)?.find((item) => item.id === String(id)) ?? null;
    const response = (result: PhotoActionOutcome | undefined) => ({
        ok: result === 'confirmed',
        raw: result === 'confirmed' || result === 'refused' ? { success: result === 'confirmed' } : null,
        unclear: result === 'uncertain',
    });
    const executeSite = async (kind: 'fill' | 'key', id: string | number) => {
        const target = findChallenge(id);
        const run = target && preparePageCurrencyAction(doc, angular, accountId, target, kind);
        return response(await run?.());
    };
    return {
        ...createPageLibraryStrategy({ doc, angular, accountId, findChallenge }),
        getActiveChallenges: async () => {
            const challenges = listPageChallenges(doc, angular, accountId);
            return challenges ? { challenges, pruneUnsafe: true } : { challenges: [], fetchFailed: true };
        },
        getBankroll: async () => readPageBankroll(doc, angular, accountId),
        keyUnlock: async (id) => executeSite('key', id),
        exposureAutofill: async (id, memberId) =>
            String(memberId) === accountId ? executeSite('fill', id) : response(undefined),
        swapPhoto: async (id, oldPhotoId, newPhotoId) => {
            const target = findChallenge(id);
            const run =
                target &&
                preparePageLibraryAction(doc, angular, accountId, target, {
                    kind: 'swap',
                    oldPhotoId: String(oldPhotoId),
                    newPhotoId: String(newPhotoId),
                });
            return response(await run?.());
        },
    };
}

export function guardAutomaticCurrency(
    strategy: CurrencyStrategy,
    lease: MutationLease,
    signal: AbortSignal,
    uncertain: () => void,
): CurrencyStrategy {
    const guarded = async (action: string, target: string | number, run: () => Promise<ActionResult>) => {
        const answer: { result?: ActionResult } = {};
        const outcome = await lease.dispatch({
            source: 'scheduled',
            action,
            target,
            irreversible: true,
            validate: async () => !signal.aborted,
            execute: async () => {
                answer.result = await run();
                if (answer.result.unclear) return 'uncertain';
                return answer.result.ok ? 'confirmed' : 'blocked';
            },
        });
        if (outcome === 'uncertain' || outcome === 'unavailable') {
            uncertain();
            return { ok: false, raw: null, unclear: true };
        }
        return answer.result ?? { ok: false, raw: null };
    };
    return {
        ...strategy,
        keyUnlock: (...args) => guarded('key', args[0], () => strategy.keyUnlock(...args)),
        exposureAutofill: (...args) => guarded('fill', args[0], () => strategy.exposureAutofill(...args)),
        swapPhoto: (...args) => guarded('swap', args[0], () => strategy.swapPhoto(...args)),
    };
}

export async function dispatchPageCurrencyAction(
    lease: MutationLease,
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    challengeId: string | number,
    action: 'fill' | 'key',
    confirmed: boolean,
) {
    const { CURRENCY_OUTCOME } = await import('../../../core/voting/currencyActions');
    const failure = (outcome: string) => ({ success: false as const, outcome, error: outcome });
    if (!isIdArg(challengeId)) return failure(CURRENCY_OUTCOME.invalidArgs);
    if (confirmed !== true) return failure(CURRENCY_OUTCOME.needsConfirm);
    const settings = await import('../../../core/settings');
    if (settings.scenarioSubjectAvailable(challengeId) === false) return failure(CURRENCY_OUTCOME.notAvailable);
    const currency = await import('../../../core/services/currencyActions');
    const logger = await import('../../../core/logger');
    let outcome: string = CURRENCY_OUTCOME.apiFailed;
    const result = await lease.dispatch({
        source: 'manual',
        action,
        target: challengeId,
        irreversible: true,
        confirm: async () => confirmed === true,
        validate: async () => readPageAccount(doc, angular) === accountId,
        execute: async () => {
            const strategy = createPageCurrencyStrategy(doc, angular, accountId);
            const locked = await currency.withSpendLock(() =>
                action === 'fill'
                    ? currency.fillExposure(challengeId, accountId, { strategy, logger })
                    : currency.unlockBoostWithKey(challengeId, accountId, { strategy, logger }),
            );
            if (locked.busy) {
                outcome = CURRENCY_OUTCOME.busy;
                return 'blocked';
            }
            outcome = locked.value.outcome;
            return locked.value.ok ? 'confirmed' : outcome === CURRENCY_OUTCOME.unclear ? 'uncertain' : 'blocked';
        },
    });
    if (result === 'confirmed') return { success: true as const, outcome: CURRENCY_OUTCOME.ok };
    if (result === 'uncertain') outcome = CURRENCY_OUTCOME.unclear;
    return failure(outcome);
}
