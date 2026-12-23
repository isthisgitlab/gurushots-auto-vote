import { ID_PATTERN } from '../format/photoUrl';
import { isInteger } from '../numbers';
import { isPlainObject } from '../plainObject';
import { validateVideoMediaUrl } from '../platform/videoMedia';
import type { SnapImage, SnapVoteResult, TurboSession } from '../types/gurushots';
import type { SnapScoreResult, SnapScoreVideo } from '../types/gurushots/voting';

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
// omitted item cannot move the next answer onto a different image.
const parseSnapImages = (images: readonly unknown[]): SnapImage[] | null => {
    const parsed: SnapImage[] = [];
    for (const image of images) {
        if (!isPlainObject(image) || !isHexId(image.image_id) || !isHexId(image.member_id)) return null;
        parsed.push({ imageId: image.image_id, memberId: image.member_id });
    }
    return parsed.length > 0 ? parsed : null;
};

const parseSnapScoreVideos = (images: readonly unknown[]): SnapScoreVideo[] | null => {
    const parsed: SnapScoreVideo[] = [];
    for (const image of images) {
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
        parsed.push({
            imageId: image.image_id,
            memberId: image.member_id,
            durationMs: Math.max(1, Math.round(image.duration_ms)),
            mediaUrl: image.media_url,
        });
    }
    return parsed.length > 0 ? parsed : null;
};

const parseSnapSession = (response: unknown): TurboSession | null => {
    if (
        !isPlainObject(response) ||
        response.session_type !== '2.0' ||
        typeof response.session_id !== 'string' ||
        response.session_id === '' ||
        !Array.isArray(response.images) ||
        typeof response.caption !== 'string'
    ) {
        return null;
    }
    if (response.kind === 'score') {
        if (!isInteger(response.max_score) || response.max_score < 2) return null;
        const images = parseSnapScoreVideos(response.images);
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
    if (response.kind !== undefined) return null;
    const images = parseSnapImages(response.images);
    if (!images || !hasValidPosition(response.position, images.length)) return null;
    return {
        kind: 'snap',
        sessionId: response.session_id,
        position: response.position,
        caption: response.caption,
        images,
    };
};

const emptySnapScoreResult = (unclear: boolean): SnapScoreResult => ({
    ok: false,
    completed: false,
    communityAvg: null,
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

export { parseSnapSession, emptySnapScoreResult, snapScoreResult, snapVoteResult };
