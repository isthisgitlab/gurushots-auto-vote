import { listPageChallenges, readPageAccount } from './pageAdapter';
import { platform } from '../../core/platform/port';
import { isPlainObject } from '../../core/plainObject';
import {
    SNAP_CAPABILITIES,
    emptySnapScoreResult,
    parseSnapSession,
    snapRoundRequest,
    snapScoreResult,
    snapVoteResult,
} from '../../core/voting/snapCodec';
import type { PageChallenge, SiteAngular } from './pageAdapter';
import type { SnapTransport } from '../../core/strategies/real/snapGame';
import type { TurboSession } from '../../core/types/gurushots';
import type { SnapRoundAnswer } from '../../core/types/gurushots/voting';

type Observer = { next(value: unknown): void; error(): void; complete(): void };
type RequestService = {
    request(input: Record<string, unknown>): { subscribe(observer: Observer): { unsubscribe(): void } };
};
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const hasRequest = (value: unknown): value is { requestService: RequestService } =>
    record(value) && record(value.requestService) && typeof value.requestService.request === 'function';

// The site's reply to a Snap call; anything else leaves the outcome unknown.
const siteReply = (result: unknown): Record<string, unknown> & { success: boolean } => {
    if (!isPlainObject(result) || typeof result.success !== 'boolean') throw new Error('Action unavailable');
    return { ...result, success: result.success };
};

const onScale = (score: number, maxScore: number): boolean =>
    Number.isInteger(score) && score >= 1 && score <= maxScore;

// Best first, each photo of the set at most once: all of them, or only the best.
const isRanking = (picked: string[], ids: string[], rankingMode: 'all' | 'best'): boolean =>
    picked.length === (rankingMode === 'best' ? 1 : ids.length) &&
    new Set(picked).size === picked.length &&
    picked.every((id) => ids.includes(id));

/** Whether the answer is for the round at `position`, names only its items and fits the session's kind. */
const fitsRound = (session: TurboSession, position: number, answer: SnapRoundAnswer): boolean => {
    if (!('rounds' in session) || session.kind !== answer.kind) return false;
    const round = session.rounds[position];
    if (round?.roundId !== (answer.kind === 'ranked' ? answer.setId : answer.pairId)) return false;
    const ids = round.items.map((item) => item.imageId);
    if (answer.kind === 'pair') return ids.includes(answer.winnerImageId);
    if (session.kind === 'scored_pair' && answer.kind === 'scored_pair') {
        return onScale(answer.leftScore, session.maxScore) && onScale(answer.rightScore, session.maxScore);
    }
    return (
        session.kind === 'ranked' && answer.kind === 'ranked' && isRanking(answer.imageIds, ids, session.rankingMode)
    );
};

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
        endPoint:
            | 'start_turbo_session'
            | 'submit_snap_vote'
            | 'submit_snap_score'
            | ReturnType<typeof snapRoundRequest>['endPoint'],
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
    // A scored, pair or ranking answer: an unreadable or missing reply leaves it unresolved, and nothing more is sent.
    const answerScored = async (
        endPoint: Parameters<typeof request>[0],
        body: Record<string, unknown>,
    ): Promise<ReturnType<typeof snapScoreResult>> => {
        try {
            const answer = snapScoreResult(siteReply(await request(endPoint, body)), true);
            if (answer.ok) position++;
            return answer;
        } catch {
            unresolved = true;
            return emptySnapScoreResult(true);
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
            const result = siteReply(
                await request('start_turbo_session', { challenge_id: target.id, ...SNAP_CAPABILITIES }),
            );
            if (!result.success) return null;
            if (result.session_type === '1.0') return { kind: 'classic' };
            const parsed = parseSnapSession(result);
            if (!parsed || parsed.kind === 'classic') return null;
            // Photos and videos answer by image id, so it must be unique; rounds are checked by the parser.
            if (
                'images' in parsed &&
                new Set(parsed.images.map((image) => image.imageId)).size !== parsed.images.length
            )
                return null;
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
                const answer = snapVoteResult(
                    siteReply(await request('submit_snap_vote', { session_id: sessionId, image_id: imageId, vote })),
                );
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
                !onScale(score, session.maxScore) ||
                unresolved
            )
                return emptySnapScoreResult(true);
            return answerScored('submit_snap_score', { session_id: sessionId, image_id: imageId, score });
        },
        submitSnapRound: async (sessionId, answer) => {
            if (session?.sessionId !== sessionId || !fitsRound(session, position, answer) || unresolved)
                return emptySnapScoreResult(true);
            const { endPoint, body } = snapRoundRequest(answer);
            return answerScored(endPoint, { session_id: sessionId, ...body });
        },
    };
}
