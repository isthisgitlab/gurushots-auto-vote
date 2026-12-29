/** Turbo mini-game (earn) and apply-turbo calls on the /rest/ web API: WEB header profile (x-env: WEB, x-api-version: 13). */

import { makePostRequest, postOnce } from './api-client';
import { ENDPOINTS, createWebHeaders, makeRequireValue } from './constants';
import { isInteger } from '../numbers';
import {
    SNAP_CAPABILITIES,
    emptySnapScoreResult,
    parseSnapSession,
    snapRoundRequest,
    snapScoreResult,
    snapVoteResult,
} from '../voting/snapCodec';

import type {
    ActionResult,
    ChallengeTurboResponse,
    SnapVoteResponse,
    SnapVoteResult,
    StartTurboSessionResponse,
    SuccessResponse,
    TurboBattleSet,
    TurboSelectionResponse,
    TurboSelectionResult,
    TurboSession,
} from '../types/gurushots';
import type { SnapRoundAnswer, SnapScoreResponse, SnapScoreResult } from '../types/gurushots/voting';

const TURBO_SELECTION_DELAY_MS = 1200;

const requireValue = makeRequireValue('turbo');

/**
 * Fetches the current Turbo battle set for a challenge.
 */
const getChallengeTurbo = async (challengeId: string | number, token: string): Promise<TurboBattleSet | null> => {
    requireValue(challengeId, 'challengeId');
    requireValue(token, 'token');
    const headers = createWebHeaders(token);
    const data = `challenge_id=${encodeURIComponent(String(challengeId))}`;
    const response = await makePostRequest<ChallengeTurboResponse>(ENDPOINTS.challengeTurbo, headers, data);
    if (!response || !Array.isArray(response.images)) {
        return null;
    }
    return {
        battles: response.images.map((img) => ({
            firstImageId: img.first_image?.id,
            secondImageId: img.second_image?.id,
            isSuccess: img.is_success,
        })),
        maxSelections: response.max_selections,
        requiredSelections: response.required_selections,
    };
};

/**
 * Submits a single Turbo battle pick.
 *
 * @param imageId - The chosen image's id from the battle pair.
 */
const submitTurboSelection = async (
    challengeId: string | number,
    imageId: string,
    token: string,
): Promise<TurboSelectionResult> => {
    requireValue(challengeId, 'challengeId');
    requireValue(imageId, 'imageId');
    requireValue(token, 'token');
    const headers = createWebHeaders(token);
    const data = `challenge_id=${encodeURIComponent(String(challengeId))}&image_id=${encodeURIComponent(imageId)}`;
    const response = await makePostRequest<TurboSelectionResponse>(ENDPOINTS.submitTurboSelection, headers, data);
    if (!response) {
        return { ok: false, success: false, state: null, scores: null, errorCode: null, raw: null };
    }
    return {
        ok: response.success === true && response.is_successful_selection === true,
        success: response.success === true,
        state: response.state || null,
        scores: response.scores || null,
        errorCode: response.error_code || null,
        raw: response,
    };
};

/**
 * Opens (or reopens) a turbo session. A half-played Snap session comes back with the same id and images and its
 * `position`. Repeating an open is harmless, so it keeps the default retry.
 *
 * @returns null when the request failed or the answer is not a playable session (no photos, or all answered)
 */
const startTurboSession = async (challengeId: string | number, token: string): Promise<TurboSession | null> => {
    requireValue(challengeId, 'challengeId');
    requireValue(token, 'token');
    const headers = createWebHeaders(token);
    const flags = Object.entries(SNAP_CAPABILITIES).map(([flag, on]) => `${flag}=${on}`);
    const data = [`challenge_id=${encodeURIComponent(String(challengeId))}`, ...flags].join('&');
    const response = await makePostRequest<StartTurboSessionResponse>(ENDPOINTS.startTurboSession, headers, data);
    if (!response || response.success !== true) {
        return null;
    }
    if (response.session_type === '1.0') {
        return { kind: 'classic' };
    }
    return parseSnapSession(response);
};

/**
 * Answers one Snap photo. Sent once and never retried: a repeat could land twice.
 */
const submitSnapVote = async (
    sessionId: string,
    imageId: string,
    vote: 'yes' | 'no',
    token: string,
): Promise<SnapVoteResult> => {
    requireValue(sessionId, 'sessionId');
    requireValue(imageId, 'imageId');
    requireValue(token, 'token');
    const headers = createWebHeaders(token);
    const data = `session_id=${encodeURIComponent(sessionId)}&image_id=${encodeURIComponent(imageId)}&vote=${vote}`;
    const outcome = await postOnce<SnapVoteResponse>(ENDPOINTS.submitSnapVote, headers, data);
    if (outcome.kind !== 'body') {
        return {
            ok: false,
            completed: false,
            communityPct: null,
            errorCode: null,
            unclear: outcome.kind === 'unclear',
            serverAnswered: false,
        };
    }
    return snapVoteResult(outcome.body);
};

/** Sends one scored, pair or ranking answer once and maps its reply. */
const postSnapAnswer = async (url: string, data: string, token: string): Promise<SnapScoreResult> => {
    const outcome = await postOnce<SnapScoreResponse>(url, createWebHeaders(token), data, true);
    if (outcome.kind === 'unclear') {
        return emptySnapScoreResult(true);
    }
    if (outcome.kind === 'body') return snapScoreResult(outcome.body, true);
    return outcome.response ? snapScoreResult(outcome.response, false) : emptySnapScoreResult(false);
};

/** Answers one scored Snap video. Sent once except for the runner's explicit too-early retry. */
const submitSnapScore = async (
    sessionId: string,
    imageId: string,
    score: number,
    token: string,
): Promise<SnapScoreResult> => {
    requireValue(sessionId, 'sessionId');
    requireValue(imageId, 'imageId');
    requireValue(token, 'token');
    if (!isInteger(score)) throw new Error('turbo: score must be an integer');
    const data = `session_id=${encodeURIComponent(sessionId)}&image_id=${encodeURIComponent(imageId)}&score=${score}`;
    return postSnapAnswer(ENDPOINTS.submitSnapScore, data, token);
};

const SNAP_ROUND_URLS = {
    submit_snap_pair_vote: ENDPOINTS.submitSnapPairVote,
    submit_snap_pair_score: ENDPOINTS.submitSnapPairScore,
    submit_snap_ranking: ENDPOINTS.submitSnapRanking,
} as const;

/** A list is sent with an index per member, in order (`image_ids[0]=…&image_ids[1]=…`), as the website sends it. */
const formField = ([key, value]: [string, string | number | string[]]): string[] =>
    Array.isArray(value)
        ? value.map((member, index) => `${encodeURIComponent(`${key}[${index}]`)}=${encodeURIComponent(member)}`)
        : [`${key}=${encodeURIComponent(value)}`];

/** Answers one Snap pair or ranked set. Sent once except for the runner's explicit too-early retry. */
const submitSnapRound = async (sessionId: string, answer: SnapRoundAnswer, token: string): Promise<SnapScoreResult> => {
    requireValue(sessionId, 'sessionId');
    requireValue(token, 'token');
    const { endPoint, body } = snapRoundRequest(answer);
    const data = Object.entries({ session_id: sessionId, ...body })
        .flatMap(formField)
        .join('&');
    return postSnapAnswer(SNAP_ROUND_URLS[endPoint], data, token);
};

/**
 * Applies a won Turbo to one of the user's entry images.
 *
 * @param imageId - The user's entry photo id (from member.ranking.entries[].id).
 */
const applyTurbo = async (challengeId: string | number, imageId: string, token: string): Promise<ActionResult> => {
    requireValue(challengeId, 'challengeId');
    requireValue(imageId, 'imageId');
    requireValue(token, 'token');
    const headers = createWebHeaders(token);
    const data = `challenge_id=${encodeURIComponent(String(challengeId))}&image_id=${encodeURIComponent(imageId)}`;
    const response = await makePostRequest<SuccessResponse>(ENDPOINTS.setTurbo, headers, data);
    if (!response) {
        return { ok: false, raw: null };
    }
    return {
        ok: response.success === true,
        raw: response,
    };
};

export {
    getChallengeTurbo,
    submitTurboSelection,
    applyTurbo,
    startTurboSession,
    submitSnapVote,
    submitSnapScore,
    submitSnapRound,
    TURBO_SELECTION_DELAY_MS,
};
