import { readPageAccount } from './pageAdapter';
import type { SiteAngular } from './pageAdapter';
import type { Challenge } from '../../core/types/gurushots';

type SiteRecord = Record<string, unknown>;
type Subscription = { unsubscribe(): void };
type Observer = { next(value: unknown): void; error(): void; complete(): void };
type RequestService = { request(input: object): { subscribe(observer: Observer): Subscription } };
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
export async function readPageDiscovery(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    filter: 'open' | 'upcoming',
): Promise<Challenge[] | null> {
    const pages = doc.querySelectorAll('ng1-challenges-joined');
    if (pages.length !== 1 || !accountId || readPageAccount(doc, angular) !== accountId) return null;
    try {
        const candidate: unknown = angular.element(pages[0]).injector()?.get('NgChallengesService');
        if (
            !record(candidate) ||
            !record(candidate.requestService) ||
            typeof candidate.requestService.request !== 'function' ||
            readPageAccount(doc, angular) !== accountId
        )
            return null;
        const service = candidate.requestService as RequestService;
        const result = await new Promise<unknown>((resolve) => {
            let subscription: Subscription | undefined;
            let settled = false;
            const finish = (value: unknown) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try {
                    subscription?.unsubscribe();
                } finally {
                    resolve(value);
                }
            };
            const timer = setTimeout(() => finish(null), 30000);
            try {
                subscription = service
                    .request({
                        endPoint: 'get_member_challenges',
                        body: { filter },
                        endPointController: 'rest',
                        getMockData: false,
                        mockDataState: 1,
                        force: true,
                    })
                    .subscribe({ next: finish, error: () => finish(null), complete: () => finish(null) });
                if (settled) subscription.unsubscribe();
            } catch {
                finish(null);
            }
        });
        if (
            readPageAccount(doc, angular) !== accountId ||
            !record(result) ||
            result.success !== true ||
            !Array.isArray(result.items)
        )
            return null;
        const items: Challenge[] = [];
        for (const raw of result.items) {
            const item = challengeFrom(raw);
            if (!item || items.some((other) => String(other.id) === String(item.id))) return null;
            items.push(item);
        }
        return items;
    } catch {
        return null;
    }
}
