import { readPageAccount } from './pageAdapter';
import type { SiteAngular } from './pageAdapter';
import type { CompletedChallenge, Mission } from '../../core/types/gurushots';
import type { PhotoActionOutcome } from './pagePhotoActions';

type SiteRecord = Record<string, unknown>;
type Observable = {
    subscribe(observer: { next(value: unknown): void; error(): void; complete(): void }): { unsubscribe(): void };
};
type RequestService = { requestService: { request(input: SiteRecord): Observable } };
type MissionService = { claimRewards(id: string | number): Observable };
type RestService = { claimResources(id: string | number): Promise<unknown> };
const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;
const id = (value: unknown): value is string | number =>
    (typeof value === 'string' && value.length > 0) || (typeof value === 'number' && Number.isFinite(value));

export function createPageRewards(doc: Document, angular: SiteAngular, account: string) {
    const current = () => !!account && readPageAccount(doc, angular) === account;
    const service = (name: string): unknown => {
        const pages = doc.querySelectorAll('ng1-challenges-joined');
        return pages.length === 1 && current() ? angular.element(pages[0]).injector()?.get(name) : null;
    };
    const observe = (source: Observable): Promise<unknown> =>
        new Promise((resolve) => {
            let settled = false;
            let subscription: { unsubscribe(): void } | undefined;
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
                subscription = source.subscribe({
                    next: finish,
                    error: () => finish(null),
                    complete: () => finish(null),
                });
                if (settled) subscription.unsubscribe();
            } catch {
                finish(null);
            }
        });
    const read = async (endpoint: string, body: SiteRecord): Promise<unknown> => {
        try {
            const candidate = service('NgChallengesService');
            if (
                !record(candidate) ||
                !record(candidate.requestService) ||
                typeof candidate.requestService.request !== 'function'
            )
                return null;
            const source: unknown = (candidate as RequestService).requestService.request({
                endPoint: endpoint,
                body,
                endPointController: 'rest',
                getMockData: false,
                mockDataState: 1,
                force: true,
            });
            if (!record(source) || typeof source.subscribe !== 'function' || !current()) return null;
            const result = await observe(source as Observable);
            return current() ? result : null;
        } catch {
            return null;
        }
    };
    const readMissions = async (): Promise<Mission[] | null> => {
        const response = await read('get_my_missions', {});
        if (
            !record(response) ||
            response.success !== true ||
            !Array.isArray(response.list) ||
            !response.list.every((item: unknown) => record(item) && id(item.id))
        )
            return null;
        return response.list as Mission[];
    };
    const readCompletedChallenges = async (start: number, limit: number): Promise<CompletedChallenge[] | null> => {
        if (!Number.isInteger(start) || start < 0 || !Number.isInteger(limit) || limit < 1) return null;
        const response = await read('get_my_completed_challenges', { start, limit });
        if (
            !record(response) ||
            response.success === false ||
            !Array.isArray(response.completed_challenges) ||
            !response.completed_challenges.every((item: unknown) => record(item) && id(item.id))
        )
            return null;
        return response.completed_challenges as CompletedChallenge[];
    };
    const prepareClaim = (
        kind: 'mission' | 'challenge',
        target: string | number,
    ): (() => Promise<PhotoActionOutcome>) | null => {
        if (!id(target) || !current()) return null;
        let sent = false;
        return async () => {
            if (sent || !current()) return 'blocked';
            try {
                const candidate = service(kind === 'mission' ? 'MissionsService' : 'RestManager');
                if (!record(candidate) || !current()) return 'blocked';
                if (kind === 'mission') {
                    if (typeof candidate.claimRewards !== 'function') return 'blocked';
                    sent = true;
                    const source: unknown = (candidate as MissionService).claimRewards(target);
                    if (!record(source) || typeof source.subscribe !== 'function') return 'uncertain';
                    const response = await observe(source as Observable);
                    if (!current() || !record(response)) return 'uncertain';
                    return response.success === true
                        ? 'confirmed'
                        : response.success === false
                          ? 'refused'
                          : 'uncertain';
                }
                if (typeof candidate.claimResources !== 'function') return 'blocked';
                sent = true;
                const response: unknown = await (candidate as RestService).claimResources(target);
                if (!current() || !record(response)) return 'uncertain';
                return response.success === true ? 'confirmed' : response.success === false ? 'refused' : 'uncertain';
            } catch {
                return sent ? 'uncertain' : 'blocked';
            }
        };
    };
    return { readMissions, readCompletedChallenges, prepareClaim };
}
