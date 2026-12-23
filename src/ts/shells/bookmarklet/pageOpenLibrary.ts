import { readPageAccount } from './pageAdapter';
import { readPageDiscovery } from './pageDiscovery';
import type { SiteAngular } from './pageAdapter';
import type { PageLibraryQuery } from './pageLibrary';

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const libraryService = (value: unknown): value is { getPhotosPrivate(query: PageLibraryQuery): Promise<unknown> } =>
    record(value) && typeof value.getPhotosPrivate === 'function';

/** Read eligible photos only while the challenge is in a fresh account-bound discovery list. */
export async function readPageOpenLibrary(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    query: PageLibraryQuery,
): Promise<unknown | null> {
    if (!accountId || query.member_id !== accountId || !query.c_id || query.usage !== 'submit') return null;
    try {
        const pages = doc.querySelectorAll('ng1-challenges-joined');
        if (pages.length !== 1 || readPageAccount(doc, angular) !== accountId) return null;
        const includesTarget = async (filter: 'open' | 'upcoming') =>
            (await readPageDiscovery(doc, angular, accountId, filter))?.some(
                (challenge) => String(challenge.id) === query.c_id,
            ) === true;
        const filter = (await includesTarget('open')) ? 'open' : (await includesTarget('upcoming')) ? 'upcoming' : null;
        if (!filter || readPageAccount(doc, angular) !== accountId) return null;
        const service = angular.element(pages[0]).injector()?.get('PhotosManager');
        if (!libraryService(service)) return null;
        const response = await service.getPhotosPrivate(query);
        if (readPageAccount(doc, angular) !== accountId) return null;
        return (await includesTarget(filter)) && readPageAccount(doc, angular) === accountId ? response : null;
    } catch {
        return null;
    }
}
