import { listPageChallenges } from '../pageAdapter';
import { createPageJoinDeps } from '../pageJoinStrategy';
import type { SiteAngular } from '../pageAdapter';
import type { MutationLease } from '../run/dispatcher';
import type { ActionResult } from '../../../core/types/gurushots';
import type { JoinDeps } from '../../../core/services/joinChallenges';

export async function createGuardedPageJoin(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    lease: MutationLease,
    accountReady: () => boolean,
    onUnclear: () => void,
    rememberScope?: (filter: 'open' | 'upcoming', ids: Array<string | number>) => Promise<boolean>,
): Promise<JoinDeps> {
    const { joinStateStore, refreshJoinStateAsync } = await import('../../../core/joinStateStore');
    const site = createPageJoinDeps({ doc, angular, accountId, joinStateStore, onUnclear });
    const guarded = async (action: string, id: string | number, run: () => Promise<ActionResult>) => {
        const answer: { value?: ActionResult } = {};
        const outcome = await lease.dispatch({
            source: 'scheduled',
            action,
            target: id,
            irreversible: true,
            validate: async () => accountReady(),
            execute: async () => {
                answer.value = await run();
                if (answer.value.unclear) return 'uncertain';
                return answer.value.ok ? 'confirmed' : 'blocked';
            },
        });
        if (outcome === 'uncertain' || outcome === 'unavailable') {
            onUnclear();
            return { ok: false, raw: null, unclear: true };
        }
        return answer.value ?? { ok: false, raw: null };
    };
    return {
        ...site,
        accountReady,
        getMemberChallenges: async (token, filter = 'open') => {
            const list = await site.getMemberChallenges(token, filter);
            if (!list || !accountReady()) return null;
            return !rememberScope ||
                (await rememberScope(
                    filter,
                    list.map(({ id }) => id),
                ))
                ? list
                : null;
        },
        refreshJoinState: refreshJoinStateAsync,
        getActiveChallenges: async () => {
            const challenges = accountReady() ? listPageChallenges(doc, angular, accountId) : null;
            return challenges ? { challenges, pruneUnsafe: true } : { challenges: [], fetchFailed: true };
        },
        coinsUnlock: (...args) => guarded('join-unlock', args[0], () => site.coinsUnlock(...args)),
        submitToChallenge: (...args) => guarded('join-submit', args[0], () => site.submitToChallenge(...args)),
    };
}
