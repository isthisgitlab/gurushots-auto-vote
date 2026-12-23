import { listPageChallenges, readPageAccount } from './pageAdapter';
import type { PageChallenge, SiteAngular } from './pageAdapter';
import type { TurboGameOptions } from '../../core/strategies/real/snapGame';
import type { TurboBattleSet, TurboSelectionResult } from '../../core/types/gurushots';

type SiteRecord = Record<string, unknown>;
type Observer = { next(value: unknown): void; error(): void; complete(): void };
type Subscription = { unsubscribe(): void };
type SiteRequest = { request(input: SiteRecord): { subscribe(observer: Observer): Subscription } };
const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;
const requestService = (value: unknown): value is { requestService: SiteRequest } =>
    record(value) && record(value.requestService) && typeof value.requestService.request === 'function';

/** Prepare a Classic game for one account and challenge. The caller owns the dispatch guard. */
export function preparePageClassicTurbo(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    target: PageChallenge,
): NonNullable<TurboGameOptions['classicTransport']> | null {
    if (!accountId || !record(target.controller.challenge)) return null;
    const challenge = target.controller.challenge;
    const current = (): boolean => {
        const row = listPageChallenges(doc, angular, accountId)?.find((item) => item.id === target.id);
        return (
            readPageAccount(doc, angular) === accountId &&
            row?.row === target.row &&
            row.controller === target.controller &&
            row.controller.challenge === challenge
        );
    };
    if (!current()) return null;
    let active = false;
    let unresolved = false;
    let allowed = new Set<string>();
    const request = async (endpoint: 'get_challenge_turbo' | 'submit_challenge_turbo_selection', body: SiteRecord) => {
        if (active || !current()) throw new Error('Action unavailable');
        const service: unknown = angular.element(target.row).injector()?.get('NgChallengesService');
        if (!requestService(service) || !current()) throw new Error('Action unavailable');
        active = true;
        try {
            const response = await new Promise<unknown>((resolve, reject) => {
                let subscription: Subscription | undefined;
                let settled = false;
                const finish = (value: unknown, failed: boolean): void => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(timer);
                    try {
                        subscription?.unsubscribe();
                    } catch {
                        failed = true;
                    }
                    if (failed) reject(new Error('Action unavailable'));
                    else resolve(value);
                };
                const timer = setTimeout(() => finish(null, true), 30000);
                try {
                    subscription = service.requestService
                        .request({
                            endPoint: endpoint,
                            body,
                            endPointController: 'rest',
                            getMockData: false,
                            mockDataState: 1,
                            force: true,
                        })
                        .subscribe({
                            next: (value) => finish(value, false),
                            error: () => finish(null, true),
                            complete: () => finish(null, true),
                        });
                    if (settled) subscription.unsubscribe();
                } catch {
                    finish(null, true);
                }
            });
            if (!current()) throw new Error('Action unavailable');
            return response;
        } finally {
            active = false;
        }
    };
    return {
        getChallengeTurbo: async (challengeId): Promise<TurboBattleSet | null> => {
            if (unresolved || String(challengeId) !== target.id) throw new Error('Action unavailable');
            allowed = new Set();
            const result = await request('get_challenge_turbo', { challenge_id: target.id });
            if (!record(result) || result.success !== true || !Array.isArray(result.images))
                throw new Error('Action unavailable');
            const battles: TurboBattleSet['battles'] = [];
            const ids = new Set<string>();
            const available = new Set<string>();
            for (const pair of result.images) {
                if (!record(pair) || !record(pair.first_image) || !record(pair.second_image))
                    throw new Error('Action unavailable');
                const first = pair.first_image.id;
                const second = pair.second_image.id;
                if (
                    typeof first !== 'string' ||
                    !first ||
                    typeof second !== 'string' ||
                    !second ||
                    ids.has(first) ||
                    ids.has(second) ||
                    first === second ||
                    (typeof pair.is_success !== 'boolean' && pair.is_success !== null)
                )
                    throw new Error('Action unavailable');
                ids.add(first);
                ids.add(second);
                if (pair.is_success === null) {
                    available.add(first);
                    available.add(second);
                }
                battles.push({ firstImageId: first, secondImageId: second, isSuccess: pair.is_success });
            }
            allowed = available;
            return { battles };
        },
        submitTurboSelection: async (challengeId, imageId): Promise<TurboSelectionResult> => {
            if (unresolved || String(challengeId) !== target.id || !allowed.delete(imageId))
                throw new Error('Action unavailable');
            try {
                const result = await request('submit_challenge_turbo_selection', {
                    challenge_id: target.id,
                    image_id: imageId,
                });
                if (
                    !record(result) ||
                    result.success !== true ||
                    typeof result.is_successful_selection !== 'boolean' ||
                    (result.state !== 'IN_PROGRESS' && result.state !== 'WON')
                )
                    throw new Error('Action unavailable');
                return {
                    ok: result.is_successful_selection,
                    success: true,
                    state: result.state,
                    scores: null,
                    errorCode: null,
                    raw: null,
                };
            } catch {
                unresolved = true;
                throw new Error('Action unavailable');
            }
        },
    };
}
