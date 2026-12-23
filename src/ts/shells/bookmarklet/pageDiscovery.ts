import { readAccountPageObservable, type PageObservable } from './pageObservable';
import { projectActiveChallenge } from './pageAdapter';
import type { SiteAngular } from './pageAdapter';
import type { Challenge } from '../../core/types/gurushots';

type SiteRecord = Record<string, unknown>;
type RequestService = { request(input: object): PageObservable };
const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function challengeFrom(value: unknown): Challenge | null {
    if (
        !record(value) ||
        !((typeof value.id === 'string' && value.id.length > 0) || finite(value.id)) ||
        typeof value.title !== 'string' ||
        !finite(value.start_time) ||
        !finite(value.close_time) ||
        !finite(value.entries) ||
        !finite(value.players)
    )
        return null;
    if (value.join_coins !== undefined && (!finite(value.join_coins) || value.join_coins < 0)) return null;
    if (value.max_players != null && !finite(value.max_players)) return null;
    if (
        value.member != null &&
        (!record(value.member) || (value.member.submit_state != null && typeof value.member.submit_state !== 'string'))
    )
        return null;
    return {
        id: value.id,
        title: value.title,
        start_time: value.start_time,
        close_time: value.close_time,
        entries: value.entries,
        players: value.players,
        ...(typeof value.type === 'string' ? { type: value.type } : {}),
        ...(typeof value.url === 'string' ? { url: value.url } : {}),
        ...(typeof value.badge === 'string' ? { badge: value.badge } : {}),
        ...(Array.isArray(value.tags) && value.tags.every((tag: unknown) => typeof tag === 'string')
            ? { tags: value.tags }
            : {}),
        ...(finite(value.join_coins) ? { join_coins: value.join_coins } : {}),
        ...(record(value.member) && typeof value.member.submit_state === 'string'
            ? { member: { submit_state: value.member.submit_state } }
            : {}),
        ...(finite(value.max_players) ? { max_players: value.max_players } : {}),
        ...(finite(value.max_photo_submits) ? { max_photo_submits: value.max_photo_submits } : {}),
        ...(finite(value.votes) ? { votes: value.votes } : {}),
    };
}

/** Read fresh site data. A failed or malformed list is null, never an empty success. */
async function requestPageChallengeList(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    endPoint: 'get_member_challenges' | 'get_my_active_challenges',
    body: object,
): Promise<SiteRecord | null> {
    const result = await readAccountPageObservable(doc, angular, accountId, (getService) => {
        const candidate = getService('NgChallengesService');
        if (
            !record(candidate) ||
            !record(candidate.requestService) ||
            typeof candidate.requestService.request !== 'function'
        )
            return null;
        const service = candidate.requestService as RequestService;
        return () =>
            service.request({
                endPoint,
                body,
                endPointController: 'rest',
                getMockData: false,
                mockDataState: 1,
                force: true,
            });
    });
    return record(result) ? result : null;
}

function projectList(values: unknown, project: (value: unknown) => Challenge | null): Challenge[] | null {
    if (!Array.isArray(values)) return null;
    const items: Challenge[] = [];
    const seenIds = new Set<string>();
    for (const raw of values) {
        const item = project(raw);
        if (!item) return null;
        const id = String(item.id);
        if (seenIds.has(id)) return null;
        seenIds.add(id);
        items.push(item);
    }
    return items;
}

export function readPageDiscovery(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    filter: 'open' | 'upcoming',
): Promise<Challenge[] | null> {
    return requestPageChallengeList(doc, angular, accountId, 'get_member_challenges', { filter }).then((result) =>
        result?.success === true ? projectList(result.items, challengeFrom) : null,
    );
}

export function readPageActiveChallenges(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
): Promise<Challenge[] | null> {
    return requestPageChallengeList(doc, angular, accountId, 'get_my_active_challenges', {}).then((result) =>
        result?.success === false ? null : projectList(result?.challenges, projectActiveChallenge),
    );
}
