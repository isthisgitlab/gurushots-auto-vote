import { ID_PATTERN } from '../format/photoUrl';
import * as logger from '../logger';
import { isInteger } from '../numbers';
import { isPlainObject } from '../plainObject';
import { validateVideoMediaUrl } from '../platform/videoMedia';
import type { SnapImage, SnapVoteResult, TurboSession } from '../types/gurushots';
import type { SnapMedia, SnapRound, SnapRoundAnswer, SnapScoreResult, SnapScoreVideo } from '../types/gurushots/voting';

// The longest clip a round may hold: its length is waited out, so a wrong value would hold up the voting pass.
const SNAP_MAX_CLIP_MS = 5 * 60 * 1000;

const isHexId = (value: unknown): value is string => typeof value === 'string' && ID_PATTERN.test(value);

const isAllowedSnapVideoUrl = (value: unknown): value is string => {
    if (typeof value !== 'string') return false;
    try {
        validateVideoMediaUrl(value);
        return true;
    } catch {
        return false;
    }
};

const hasValidPosition = (position: unknown, count: number): position is number =>
    isInteger(position) && position >= 0 && position < count;

// The server position indexes the original list. Reject the whole session when one member is malformed so that an
// omitted item cannot move the next answer onto a different image. An empty list is rejected too.
const parseAll = <T>(values: readonly unknown[], parse: (value: unknown) => T | null): T[] | null => {
    const parsed: T[] = [];
    for (const value of values) {
        const result = parse(value);
        if (!result) return null;
        parsed.push(result);
    }
    return parsed.length > 0 ? parsed : null;
};

const parseSnapImage = (image: unknown): SnapImage | null =>
    isPlainObject(image) && isHexId(image.image_id) && isHexId(image.member_id)
        ? { imageId: image.image_id, memberId: image.member_id }
        : null;

const parseSnapVideo = (image: unknown): SnapScoreVideo | null => {
    if (
        !isPlainObject(image) ||
        !isHexId(image.image_id) ||
        !isHexId(image.member_id) ||
        image.media_type !== 'video' ||
        typeof image.duration_ms !== 'number' ||
        !Number.isFinite(image.duration_ms) ||
        image.duration_ms <= 0 ||
        !isAllowedSnapVideoUrl(image.media_url)
    ) {
        return null;
    }
    if (image.duration_ms > SNAP_MAX_CLIP_MS) {
        logger.withCategory('turbo').warning('Snap clip is too long to play', { durationMs: image.duration_ms });
        return null;
    }
    return {
        imageId: image.image_id,
        memberId: image.member_id,
        durationMs: Math.max(1, Math.round(image.duration_ms)),
        mediaUrl: image.media_url,
    };
};

// An item of a pair or a set. `type` is the set's media type; a plain pair has none, so absent means image.
const parseSnapMedia = (item: unknown, type: unknown): SnapMedia | null => {
    if (!isPlainObject(item)) return null;
    const mediaType = item.media_type ?? type ?? 'image';
    if (type !== undefined && mediaType !== type) return null;
    if (mediaType === 'video') return parseSnapVideo({ ...item, media_type: mediaType });
    return mediaType === 'image' ? parseSnapImage(item) : null;
};

const parseSnapRound = (id: unknown, items: readonly unknown[], type: unknown, description: unknown) => {
    if (typeof id !== 'string' || id === '') return null;
    const parsed = parseAll(items, (item) => parseSnapMedia(item, type));
    if (!parsed) return null;
    if (new Set(parsed.map((media) => media.imageId)).size !== parsed.length) return null;
    const round: SnapRound = {
        roundId: id,
        items: parsed,
        promptDescription: typeof description === 'string' ? description : '',
    };
    return round;
};

const parseSnapRounds = (rounds: unknown, parse: (round: Record<string, unknown>) => SnapRound | null) =>
    Array.isArray(rounds) ? parseAll(rounds, (round) => (isPlainObject(round) ? parse(round) : null)) : null;

const parseSnapPairs = (pairs: unknown): SnapRound[] | null =>
    parseSnapRounds(pairs, (pair) =>
        parseSnapRound(pair.pair_id, [pair.left, pair.right], undefined, pair.prompt_description),
    );

const parseSnapSets = (sets: unknown, itemsPerRound: number): SnapRound[] | null =>
    parseSnapRounds(sets, (set) =>
        Array.isArray(set.items) && set.items.length === itemsPerRound
            ? parseSnapRound(set.set_id, set.items, set.media_type ?? 'image', set.prompt_description)
            : null,
    );

const isMaxScore = (value: unknown): value is number => isInteger(value) && value >= 2 && value <= 10;

const parseSnapRoundSession = (
    response: Record<string, unknown>,
    sessionId: string,
    caption: string,
): TurboSession | null => {
    const { kind, position, max_score: maxScore, ranking_mode: rankingMode, items_per_round: size } = response;
    const base = (rounds: SnapRound[] | null) =>
        rounds && hasValidPosition(position, rounds.length) ? { sessionId, position, caption, rounds } : null;
    if (kind === 'pair') {
        const session = base(parseSnapPairs(response.pairs));
        return session && { kind, ...session };
    }
    if (kind === 'scored_pair') {
        const session = base(parseSnapPairs(response.pairs));
        // Both sides of a scored pair are images, or both are videos.
        if (!session || !isMaxScore(maxScore)) return null;
        const mixed = session.rounds.some(({ items: [left, right] }) => 'mediaUrl' in left !== 'mediaUrl' in right);
        return mixed ? null : { kind, maxScore, ...session };
    }
    if (kind !== 'ranked' || (rankingMode !== 'all' && rankingMode !== 'best')) return null;
    if (!isInteger(size) || size < 3 || size > 5) return null;
    const session = base(parseSnapSets(response.sets, size));
    return session && { kind, rankingMode, ...session };
};

const readSnapSession = (response: unknown): TurboSession | null => {
    if (
        !isPlainObject(response) ||
        response.session_type !== '2.0' ||
        typeof response.session_id !== 'string' ||
        response.session_id === '' ||
        typeof response.caption !== 'string'
    ) {
        return null;
    }
    if (response.kind !== undefined && response.kind !== 'score') {
        return parseSnapRoundSession(response, response.session_id, response.caption);
    }
    if (!Array.isArray(response.images)) return null;
    if (response.kind === 'score') {
        if (!isInteger(response.max_score) || response.max_score < 2) return null;
        const images = parseAll(response.images, parseSnapVideo);
        if (!images || !hasValidPosition(response.position, images.length)) return null;
        return {
            kind: 'score',
            sessionId: response.session_id,
            position: response.position,
            caption: response.caption,
            maxScore: response.max_score,
            images,
        };
    }
    const images = parseAll(response.images, parseSnapImage);
    if (!images || !hasValidPosition(response.position, images.length)) return null;
    return {
        kind: 'snap',
        sessionId: response.session_id,
        position: response.position,
        caption: response.caption,
        images,
    };
};

// Server values for the log: a number, a short text, a list's length, or else only the type.
const shapeOf = (value: unknown): number | string => {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') return value.slice(0, 20);
    return Array.isArray(value) ? value.length : typeof value;
};

/** A playable Snap session, or null. A Snap game in a form the app cannot read is logged by its shape, without ids. */
const parseSnapSession = (response: unknown): TurboSession | null => {
    const session = readSnapSession(response);
    if (!session && isPlainObject(response)) {
        logger.withCategory('turbo').warning('Snap game is in a form the app cannot read', {
            sessionType: shapeOf(response.session_type),
            kind: shapeOf(response.kind),
            position: shapeOf(response.position),
            images: shapeOf(response.images),
            pairs: shapeOf(response.pairs),
            sets: shapeOf(response.sets),
            maxScore: shapeOf(response.max_score),
            rankingMode: shapeOf(response.ranking_mode),
            itemsPerRound: shapeOf(response.items_per_round),
        });
    }
    return session;
};

const emptySnapScoreResult = (unclear: boolean): SnapScoreResult => ({
    ok: false,
    completed: false,
    communityAvg: null,
    communityPct: null,
    tooEarly: false,
    retryAfterMs: null,
    sessionEnded: false,
    restartRequired: false,
    unclear,
    serverAnswered: false,
});

const snapScoreResult = (value: unknown, accepted: boolean): SnapScoreResult => {
    if (!isPlainObject(value)) return emptySnapScoreResult(true);
    const body = value;
    return {
        // A response body on an HTTP refusal is metadata for a refusal, not proof that the answer landed.
        ok: accepted && body.success === true,
        completed: accepted && body.completed === true,
        communityAvg:
            typeof body.community_avg === 'number' && Number.isFinite(body.community_avg) ? body.community_avg : null,
        communityPct:
            typeof body.community_pct === 'number' && Number.isFinite(body.community_pct) ? body.community_pct : null,
        tooEarly: body.too_early === true,
        retryAfterMs:
            typeof body.retry_after_ms === 'number' && Number.isFinite(body.retry_after_ms) && body.retry_after_ms >= 0
                ? body.retry_after_ms
                : null,
        sessionEnded: body.session_ended === true,
        restartRequired: body.restart_required === true,
        unclear: false,
        serverAnswered: true,
    };
};

const snapVoteResult = (value: unknown): SnapVoteResult => {
    const body = isPlainObject(value) ? value : {};
    return {
        ok: body.success === true,
        completed: body.completed === true,
        communityPct: typeof body.community_pct === 'number' ? body.community_pct : null,
        errorCode: typeof body.error_code === 'number' ? body.error_code : null,
        unclear: false,
        serverAnswered: true,
    };
};

// What start_turbo_session is told the app can play: the flags the website sends. Without them it answers with the
// classic game. The app and the bookmarklet share these and the answer form below, so the two cannot drift apart.
const SNAP_CAPABILITIES = {
    supports_pairs: true,
    supports_scores: true,
    supports_scored_pairs: true,
    supports_ranked: true,
} as const;

/** The endpoint and the body (without `session_id`) that answer one pair or ranked set. */
const snapRoundRequest = (answer: SnapRoundAnswer) => {
    if (answer.kind === 'pair') {
        return {
            endPoint: 'submit_snap_pair_vote' as const,
            body: { pair_id: answer.pairId, winner_image_id: answer.winnerImageId, decision_ms: answer.decisionMs },
        };
    }
    if (answer.kind === 'scored_pair') {
        return {
            endPoint: 'submit_snap_pair_score' as const,
            body: {
                pair_id: answer.pairId,
                left_score: answer.leftScore,
                right_score: answer.rightScore,
                decision_ms: answer.decisionMs,
            },
        };
    }
    return {
        endPoint: 'submit_snap_ranking' as const,
        body: { set_id: answer.setId, image_ids: answer.imageIds, decision_ms: answer.decisionMs },
    };
};

export { SNAP_CAPABILITIES, parseSnapSession, snapRoundRequest, emptySnapScoreResult, snapScoreResult, snapVoteResult };
