import { listPageChallenges, readPageAccount } from './pageAdapter';
import { platform } from '../../core/platform/port';
import { isPlainObject } from '../../core/plainObject';
import { emptySnapScoreResult, parseSnapSession, snapScoreResult, snapVoteResult } from '../../core/voting/snapCodec';
import type { PageChallenge, SiteAngular } from './pageAdapter';
import type { SnapTransport } from '../../core/strategies/real/snapGame';
import type { TurboSession } from '../../core/types/gurushots';

type Observer = { next(value: unknown): void; error(): void; complete(): void };
type RequestService = {
    request(input: Record<string, unknown>): { subscribe(observer: Observer): { unsubscribe(): void } };
};
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const hasRequest = (value: unknown): value is { requestService: RequestService } =>
    record(value) && record(value.requestService) && typeof value.requestService.request === 'function';

export function preparePageSnapTurbo(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    target: PageChallenge,
): SnapTransport | null {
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
    let session: Exclude<TurboSession, { kind: 'classic' }> | null = null;
    let position = 0;
    const request = async (
        endPoint: 'start_turbo_session' | 'submit_snap_vote' | 'submit_snap_score',
        body: Record<string, unknown>,
    ): Promise<unknown> => {
        if (active || unresolved || !current()) throw new Error('Action unavailable');
        const service: unknown = angular.element(target.row).injector()?.get('NgChallengesService');
        if (!hasRequest(service) || !current()) throw new Error('Action unavailable');
        active = true;
        try {
            const result = await new Promise<unknown>((resolve, reject) => {
                let subscription: { unsubscribe(): void } | undefined;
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
                            endPoint,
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
            return result;
        } finally {
            active = false;
        }
    };
    const voteUnclear = () => ({
        ok: false,
        completed: false,
        communityPct: null,
        errorCode: null,
        unclear: true,
        serverAnswered: false,
    });
    return {
        startTurboSession: async (challengeId) => {
            if (
                String(challengeId) !== target.id ||
                unresolved ||
                !platform().capabilities.snapAllowed ||
                !(await platform().assets.visionModel.bundled())
            )
                return null;
            session = null;
            const result = await request('start_turbo_session', { challenge_id: target.id, supports_scores: true });
            if (!isPlainObject(result) || typeof result.success !== 'boolean') throw new Error('Action unavailable');
            if (!result.success) return null;
            if (result.session_type === '1.0') return { kind: 'classic' };
            const parsed = parseSnapSession(result);
            if (!parsed || parsed.kind === 'classic') return null;
            if (new Set(parsed.images.map((image) => image.imageId)).size !== parsed.images.length) return null;
            session = parsed;
            position = parsed.position;
            return parsed;
        },
        submitSnapVote: async (sessionId, imageId, vote) => {
            if (
                !session ||
                session.kind !== 'snap' ||
                session.sessionId !== sessionId ||
                session.images[position]?.imageId !== imageId ||
                (vote !== 'yes' && vote !== 'no') ||
                unresolved
            )
                return voteUnclear();
            try {
                const result = await request('submit_snap_vote', { session_id: sessionId, image_id: imageId, vote });
                if (!isPlainObject(result) || typeof result.success !== 'boolean')
                    throw new Error('Action unavailable');
                const answer = snapVoteResult(result);
                if (answer.ok) position++;
                return answer;
            } catch {
                unresolved = true;
                return voteUnclear();
            }
        },
        submitSnapScore: async (sessionId, imageId, score) => {
            if (
                !session ||
                session.kind !== 'score' ||
                session.sessionId !== sessionId ||
                session.images[position]?.imageId !== imageId ||
                !Number.isInteger(score) ||
                score < 1 ||
                score > session.maxScore ||
                unresolved
            )
                return emptySnapScoreResult(true);
            try {
                const result = await request('submit_snap_score', { session_id: sessionId, image_id: imageId, score });
                if (!isPlainObject(result) || typeof result.success !== 'boolean')
                    throw new Error('Action unavailable');
                const answer = snapScoreResult(result, true);
                if (answer.ok) position++;
                return answer;
            } catch {
                unresolved = true;
                return emptySnapScoreResult(true);
            }
        },
    };
}
