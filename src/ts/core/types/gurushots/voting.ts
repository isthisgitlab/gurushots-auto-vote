/**
 * The voting payloads: the vote-image pool a pass votes on, and the Turbo and
 * Snap mini-game sessions with their results.
 */

import type { RankingExposure } from './ranking';
import type { TurboState } from './challenges';

/** One photo offered for voting. */
export interface VoteImage {
    id: string;
    ratio?: number;
}

/** The challenge as get_vote_images echoes it. */
interface VoteChallenge {
    id: number | string;
    title: string;
    url?: string;
}

/** get_vote_images: the pool to vote on, with the challenge's current exposure. */
export interface VoteImagesResponse {
    challenge: VoteChallenge;
    voting: { exposure: RankingExposure & { exposure_factor: number } };
    images: VoteImage[];
    /** The server's own success flag; false marks a body that carries no usable pool. */
    success?: boolean;
}

/** get_challenge_turbo. */
export interface ChallengeTurboResponse {
    images?: Array<{
        first_image?: { id?: string };
        second_image?: { id?: string };
        /** null while the battle is unresolved. */
        is_success?: boolean | null;
    }>;
    max_selections?: number;
    required_selections?: number;
}

/** One Turbo battle pair, normalized from get_challenge_turbo. */
interface TurboBattle {
    firstImageId?: string;
    secondImageId?: string;
    isSuccess?: boolean | null;
}

export interface TurboBattleSet {
    battles: TurboBattle[];
    maxSelections?: number;
    requiredSelections?: number;
}

/** submit_challenge_turbo_selection. */
export interface TurboSelectionResponse {
    success?: boolean;
    is_successful_selection?: boolean;
    state?: TurboState;
    scores?: Record<string, unknown>;
    error_code?: number;
}

export interface TurboSelectionResult {
    ok: boolean;
    success: boolean;
    state: TurboState | null;
    scores: Record<string, unknown> | null;
    errorCode: number | null;
    raw: TurboSelectionResponse | null;
}

/** start_turbo_session: '2.0' is a Snap session, '1.0' the classic game. Kind 'pair', 'scored_pair' and 'ranked' carry rounds. */
export interface StartTurboSessionResponse {
    success?: boolean;
    session_type?: string;
    session_id?: string;
    /** Answers already given in this session. */
    position?: number;
    caption?: string | null;
    sub_caption?: string | null;
    kind?: string;
    max_score?: number;
    /** Untrusted elements: narrowed to well-formed photos by startTurboSession. */
    images?: unknown[];
    /** Untrusted rounds of a 'pair' or 'scored_pair' session. */
    pairs?: unknown[];
    /** Untrusted rounds of a 'ranked' session. */
    sets?: unknown[];
    ranking_mode?: string;
    items_per_round?: number;
}

/** submit_snap_vote. */
export interface SnapVoteResponse {
    success?: boolean;
    /** True on the last answer of the session. */
    completed?: boolean;
    community_pct?: number | null;
    error_code?: number | null;
    message?: string | null;
}

/** submit_snap_score, and the pair, pair-score and ranking answers. */
export interface SnapScoreResponse {
    success?: boolean;
    /** True on the last answer of the session. */
    completed?: boolean;
    community_avg?: number | null;
    community_pct?: number | null;
    too_early?: boolean;
    retry_after_ms?: number;
    session_ended?: boolean;
    restart_required?: boolean;
}

/** One photo of a Snap session. */
export interface SnapImage {
    imageId: string;
    memberId: string;
}

/** One scored video of a Snap session. */
export interface SnapScoreVideo {
    imageId: string;
    memberId: string;
    durationMs: number;
    mediaUrl: string;
}

/** One photo or video shown inside a pair or a ranked set. */
export type SnapMedia = SnapImage | SnapScoreVideo;

/** One pair (items are left, then right) or one ranked set of a Snap session. */
export interface SnapRound {
    roundId: string;
    items: SnapMedia[];
    /** '' when the round carries none. */
    promptDescription: string;
}

interface SnapRoundSession {
    sessionId: string;
    position: number;
    caption: string;
    rounds: SnapRound[];
}

/** The answer to one pair or ranked set. `imageIds` is best first. */
export type SnapRoundAnswer =
    | { kind: 'pair'; pairId: string; winnerImageId: string; decisionMs: number }
    | { kind: 'scored_pair'; pairId: string; leftScore: number; rightScore: number; decisionMs: number }
    | { kind: 'ranked'; setId: string; imageIds: string[]; decisionMs: number };

/** A started turbo session, normalized from start_turbo_session. */
export type TurboSession =
    | { kind: 'classic' }
    | { kind: 'snap'; sessionId: string; position: number; caption: string; images: SnapImage[] }
    | {
          kind: 'score';
          sessionId: string;
          position: number;
          caption: string;
          maxScore: number;
          images: SnapScoreVideo[];
      }
    | ({ kind: 'pair' } & SnapRoundSession)
    | ({ kind: 'scored_pair'; maxScore: number } & SnapRoundSession)
    | ({ kind: 'ranked'; rankingMode: 'all' | 'best' } & SnapRoundSession);

/** The outcome of one Snap answer; `unclear` means it was sent and may have been processed. */
export interface SnapVoteResult {
    ok: boolean;
    completed: boolean;
    communityPct: number | null;
    errorCode: number | null;
    unclear: boolean;
    /** True only when a response body came back; false for a request that was refused before an answer or never left. */
    serverAnswered: boolean;
}

/** The outcome of one scored, pair or ranking Snap answer. */
export interface SnapScoreResult {
    ok: boolean;
    completed: boolean;
    communityAvg: number | null;
    /** Sent for pairs. */
    communityPct: number | null;
    tooEarly: boolean;
    retryAfterMs: number | null;
    sessionEnded: boolean;
    restartRequired: boolean;
    unclear: boolean;
    /** True only when the server sent an object response. */
    serverAnswered: boolean;
}

/** The outcome of playing one challenge's Turbo mini-game. */
export interface TurboMiniGameResult {
    played: number;
    correct: number;
    flipped: number;
    doubleFailed: number;
    won: boolean;
}

/** Why a Snap game stopped: finished, or the first thing that kept it from going on. */
export type SnapStopReason =
    | 'completed'
    | 'no-model'
    | 'unparsed-caption'
    | 'judge-failed'
    | 'unavailable'
    | 'withdrawn'
    | 'request-failed'
    | 'vote-unclear'
    | 'cancelled';

/** The outcome of playing one challenge's Snap game; `answered` counts the answers that landed in this run. */
export interface SnapGameResult {
    answered: number;
    total: number;
    /** Mean community agreement (%) over this run's answers; null with none. */
    meanAgreement: number | null;
    won: boolean;
    stopReason: SnapStopReason;
}

/** The outcome of one turbo game, tagged by which game it was. */
export type TurboGameResult = ({ kind: 'classic' } & TurboMiniGameResult) | ({ kind: 'snap' } & SnapGameResult);
