import { readPageDiscovery } from '../pageDiscovery';
import { readPageAccount } from '../pageAdapter';
import type { SiteAngular } from '../pageAdapter';

/** Caller holds the account lease while this reads and updates discovery settings. */
export async function getPageDiscovery(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    rememberScope?: (filter: 'open' | 'upcoming', ids: Array<string | number>) => Promise<boolean>,
) {
    const [open, upcoming] = await Promise.all([
        readPageDiscovery(doc, angular, accountId, 'open'),
        readPageDiscovery(doc, angular, accountId, 'upcoming'),
    ]);
    if (!open || readPageAccount(doc, angular) !== accountId)
        return { success: false as const, error: 'Could not list challenges', items: [] };
    if (
        rememberScope &&
        (!(await rememberScope(
            'open',
            open.map(({ id }) => id),
        )) ||
            (upcoming &&
                !(await rememberScope(
                    'upcoming',
                    upcoming.map(({ id }) => id),
                ))))
    )
        return { success: false as const, error: 'Could not list challenges', items: [] };
    const settings = await import('../../../core/settings');
    const { mergeDiscoverLists } = await import('../../../core/services/discoverChallenges');
    const { chosenAnnotator } = await import('../../../core/ipc/actions/chosenAnnotations');
    const { rememberOpenChallenges } = await import('../../../core/services/openChallengeCache');
    if (readPageAccount(doc, angular) !== accountId)
        return { success: false as const, error: 'Could not list challenges', items: [] };
    const horizon = settings.captureInstallationSettings(['discoverUpcomingHours']);
    const merged = mergeDiscoverLists({
        open,
        upcoming: upcoming ?? [],
        hours: horizon.ok ? horizon.values.discoverUpcomingHours : 0,
        nowSec: Date.now() / 1000,
    });
    settings.rememberOpenChallengeIds(open.map((challenge) => challenge.id));
    if (upcoming) settings.rememberUpcomingChallenges(upcoming);
    const fetched = new Set((upcoming ?? []).map((challenge) => String(challenge.id)));
    const lingering = Array.from(settings.getUpcomingChallengeIds() ?? []).filter((id) => !fetched.has(id));
    rememberOpenChallenges(merged, lingering);
    const annotate = chosenAnnotator();
    return { success: true as const, items: merged.map((challenge) => ({ ...challenge, ...annotate(challenge) })) };
}
