import { createSwapPreviews, previewKey } from '../../../core/services/swapPreviews';
import { CURRENCY_OUTCOME as outcome } from '../../../core/voting/currencyActions';
import { isIdArg } from '../../../core/ipc/isIdArg';
import { CHOSEN_PHOTO_ID_RE } from '../../../core/settings/limits';
import type { CurrencyStrategy, SpendOutcome } from '../../../core/services/currencyActions';
import type { MutationLease } from '../run/dispatcher';

const failure = (reason: string) => ({ success: false as const, outcome: reason, error: reason });

export async function createBookmarkletSwapHandlers(
    strategy: CurrencyStrategy,
    withLease: <T>(run: (lease: MutationLease) => Promise<T>) => Promise<T | null>,
    isReady: () => boolean,
) {
    const currency = await import('../../../core/services/currencyActions');
    const settings = await import('../../../core/settings');
    const logger = await import('../../../core/logger');
    const { swapBackLedger: ledger } = await import('../../../core/swapBackStore');
    const previews = createSwapPreviews();
    const spend = async (
        back: boolean,
        id: string | number,
        image: string | number,
        confirmed: boolean,
        replacement?: string | number,
    ) => {
        if (!isIdArg(id) || !isIdArg(image) || (!back && !isIdArg(replacement))) return failure(outcome.invalidArgs);
        if (confirmed !== true) return failure(outcome.needsConfirm);
        return (
            (await withLease(async (lease) => {
                if (settings.scenarioSubjectAvailable(id) === false) return failure(outcome.notAvailable);
                const imageId = String(image);
                const replacementId = String(replacement);
                if (!back && previews.take(previewKey(id, imageId)) !== replacementId)
                    return failure(outcome.staleCandidate);
                const result: { spend?: SpendOutcome } = {};
                const dispatched = await lease.dispatch({
                    source: 'manual',
                    action: back ? 'swap-back' : 'swap',
                    target: { challengeId: id, imageId, replacementId },
                    irreversible: true,
                    confirm: async () => confirmed,
                    validate: async () => isReady(),
                    execute: async () => {
                        result.spend = back
                            ? await currency.swapBack(id, imageId, '', { strategy, logger, ledger })
                            : await currency.swapEntry(id, imageId, replacementId, '', { strategy, logger, ledger });
                        if (result.spend.ok) return 'confirmed';
                        return result.spend.outcome === outcome.unclear ? 'uncertain' : 'blocked';
                    },
                });
                if (dispatched === 'confirmed') return { success: true as const, outcome: outcome.ok };
                return failure(
                    dispatched === 'uncertain' ? outcome.unclear : (result.spend?.outcome ?? outcome.apiFailed),
                );
            })) ?? failure(outcome.busy)
        );
    };
    return {
        'preview-swap-photo': async (
            _event: unknown,
            id: string | number,
            image: string | number,
            chosen?: string | number | null,
        ) => {
            if (
                !isIdArg(id) ||
                !isIdArg(image) ||
                (chosen != null && (!isIdArg(chosen) || !CHOSEN_PHOTO_ID_RE.test(String(chosen))))
            )
                return failure(outcome.invalidArgs);
            return (
                (await withLease(async () => {
                    if (settings.scenarioSubjectAvailable(id) === false) return failure(outcome.notAvailable);
                    const result = await currency.previewSwap(
                        id,
                        String(image),
                        '',
                        { strategy, logger, settings },
                        chosen == null ? {} : { chosenId: String(chosen) },
                    );
                    if (!isReady() || !result.ok) return failure(result.ok ? outcome.notAvailable : result.outcome);
                    previews.remember(previewKey(id, image), result.candidate.id);
                    return { success: true as const, outcome: outcome.ok, candidate: result.candidate };
                })) ?? failure(outcome.busy)
            );
        },
        'swap-entry-photo': (
            _event: unknown,
            id: string | number,
            image: string | number,
            replacement: string | number,
            confirmed: boolean,
        ) => spend(false, id, image, confirmed, replacement),
        'swap-back-entry-photo': (_event: unknown, id: string | number, image: string | number, confirmed: boolean) =>
            spend(true, id, image, confirmed),
        'get-swap-backs': async (_event: unknown, id: string | number) => {
            if (!isIdArg(id)) return { ...failure(outcome.invalidArgs), items: [] };
            return (
                (await withLease(async () => ({
                    success: true as const,
                    items: ledger.list(id).map(({ currentId, previousId, previousMemberId, kind }) => ({
                        currentId,
                        previousId,
                        previousMemberId,
                        kind,
                    })),
                }))) ?? { ...failure(outcome.busy), items: [] }
            );
        },
    };
}
