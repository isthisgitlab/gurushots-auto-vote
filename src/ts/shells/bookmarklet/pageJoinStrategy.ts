import { readPageAccount } from './pageAdapter';
import { readPageDiscovery } from './pageDiscovery';
import { readPageBankroll } from './pageBankroll';
import { createPageLibraryStrategy } from './pageLibraryStrategy';
import type { SiteAngular } from './pageAdapter';
import type { JoinDeps } from '../../core/services/joinChallenges/shared';
import type { ActionResult } from '../../core/types/gurushots';
import type { RawJsonStore } from '../../core/types/stores';

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
type JoinServices = {
    coinsUnlock(id: string | number, usage: string): Promise<unknown>;
};
type SubmitService = { submitToChallenge(ids: string[], id: string | number, type: string): Promise<unknown> };

/** The caller holds the account mutation lease and supplies its durable, account-scoped claim store. */
export function createPageJoinDeps({
    doc,
    angular,
    accountId,
    joinStateStore,
    onUnclear,
}: {
    doc: Document;
    angular: SiteAngular;
    accountId: string;
    joinStateStore: RawJsonStore;
    onUnclear: () => void;
}): JoinDeps {
    const library = createPageLibraryStrategy({ doc, angular, accountId });
    const open = async () => {
        const list = await readPageDiscovery(doc, angular, accountId, 'open');
        return list &&
            list.every((item) => typeof item.type === 'string' && typeof item.member?.submit_state === 'string')
            ? list
            : null;
    };
    let checkedPrices = new Map<string, number>();
    const act = async (id: string | number, submitIds?: string[]): Promise<ActionResult> => {
        let invoke: () => Promise<unknown>;
        try {
            if (readPageAccount(doc, angular) !== accountId) return { ok: false, raw: null };
            const pages = doc.querySelectorAll('ng1-challenges-joined');
            if (pages.length !== 1) return { ok: false, raw: null };
            const challenge = (await open())?.find((item) => String(item.id) === String(id));
            if (!challenge || !challenge.type || readPageAccount(doc, angular) !== accountId)
                return { ok: false, raw: null };
            if (submitIds) {
                if (
                    !submitIds.length ||
                    submitIds.some((photo) => !photo) ||
                    new Set(submitIds).size !== submitIds.length
                )
                    return { ok: false, raw: null };
                const candidate: unknown = angular.element(pages[0]).injector()?.get('challengeService');
                if (!record(candidate) || typeof candidate.submitToChallenge !== 'function')
                    return { ok: false, raw: null };
                const service = candidate as SubmitService;
                const challengeType = challenge.type;
                invoke = () => service.submitToChallenge(submitIds, id, challengeType);
            } else {
                if (!checkedPrices.has(String(id)) || checkedPrices.get(String(id)) !== challenge.join_coins)
                    return { ok: false, raw: null };
                const candidate: unknown = angular.element(pages[0]).injector()?.get('NgChallengesService');
                if (!record(candidate) || typeof candidate.coinsUnlock !== 'function') return { ok: false, raw: null };
                const service = candidate as JoinServices;
                invoke = () => service.coinsUnlock(id, 'JOIN_CHALLENGE');
            }
            if (readPageAccount(doc, angular) !== accountId) return { ok: false, raw: null };
        } catch {
            return { ok: false, raw: null };
        }
        try {
            const result = await invoke();
            if (readPageAccount(doc, angular) !== accountId || !record(result) || typeof result.success !== 'boolean') {
                onUnclear();
                return { ok: false, raw: null, unclear: true };
            }
            return { ok: result.success, raw: { success: result.success } };
        } catch {
            onUnclear();
            return { ok: false, raw: null, unclear: true };
        }
    };
    return {
        ...library,
        getSuggestedPhotoIds: (token, id) => library.getLibrarySuggestedIds(id, token).then((ids) => ids ?? []),
        joinStateStore,
        getMemberChallenges: async (_token, filter = 'open') => {
            if (filter !== 'open') return readPageDiscovery(doc, angular, accountId, filter);
            const list = await open();
            checkedPrices = new Map(
                (list ?? [])
                    .filter((item) => typeof item.join_coins === 'number')
                    .map((item) => [String(item.id), item.join_coins as number]),
            );
            return list;
        },
        getBankroll: async () => readPageBankroll(doc, angular, accountId),
        coinsUnlock: async (id) => act(id),
        submitToChallenge: async (id, ids) => act(id, ids),
    };
}
