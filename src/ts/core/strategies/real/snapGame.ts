/**
 * The Snap turbo game. The server picks its kind: photos answered yes or no, rated videos, pairs (pick one, or rate
 * both) or sets to rank. The local vision model answers; any answer counts and the last one wins the turbo. A build
 * without the model answers when `snapYesWithoutModel` is on: yes, the maximum score, the left photo or the given
 * order. This never opens the classic game (get_challenge_turbo makes the server swap a classic game in on a Snap
 * challenge), and an answer is resent only after an explicit too-early refusal: the next run resumes from the
 * server's position.
 */

import * as settings from '../../settings';
import { startTurboSession, submitSnapRound, submitSnapScore, submitSnapVote } from '../../api/turbo';
import { clearSnapAutoCooldown, markSnapUnavailable, startSnapAutoCooldown } from '../../services/turboRunLock';
import {
    hasBundledModel,
    judgeSnapFit,
    judgeSnapImage,
    judgeSnapQuality,
    SNAP_CAPTION_MAX_CHARS,
    snapPrompts,
} from '../../services/visionVerifier';
import type { SnapJudgment, SnapVisual } from '../../services/visionVerifier';
import { getRandomDelay, sleep } from '../../timing';
import * as logger from '../../logger';
import { platform } from '../../platform/port';

import type { Challenge, SnapGameResult, SnapImage, SnapStopReason, TurboSession } from '../../types/gurushots';
import type {
    SnapMedia,
    SnapRound,
    SnapRoundAnswer,
    SnapScoreResult,
    SnapScoreVideo,
} from '../../types/gurushots/voting';

// The time one round takes on top of its clips, judging included: a person reads the question and looks.
const SNAP_PACE_MIN_MS = 3000;
const SNAP_PACE_MAX_MS = 6000;
// submit_snap_vote's answer for a session that no longer exists.
const SNAP_SESSION_DEAD = 1105;
// Consecutive runs of one challenge that end without landing an answer for a transient reason before it is left alone.
const SNAP_MAX_TRANSIENT_RUNS = 3;
const SNAP_SCORE_FRAME_POSITIONS = [0.2, 0.5, 0.8] as const;
const SNAP_SCORE_RETRY_COUNT = 2;
const SNAP_SCORE_RETRY_MIN_MS = 100;
const SNAP_SCORE_RETRY_MAX_MS = 30_000;
// How often a wait or a running judgment looks at the stop flag.
const SNAP_CANCEL_POLL_MS = 250;

// Per challenge: how many consecutive runs ended without landing an answer for a transient reason.
const transientRuns = new Map<string, number>();

/** What a caller can tell a turbo game. */
export interface TurboGameOptions {
    /** Asked before each Snap photo; true stops the game. Absent: never cancelled (a manual run). */
    isCancelled?: () => boolean;
    transport?: SnapTransport;
    classicTransport?: Pick<typeof import('../../api/turbo'), 'getChallengeTurbo' | 'submitTurboSelection'>;
}

/** The cancellation, the clock, the pacing draw and the wait, replaceable so a test is deterministic. */
export interface SnapGameDeps extends TurboGameOptions {
    now?: () => number;
    /** ms one round should take in all, clips not counted. */
    pace?: () => number;
    sleep?: (ms: number) => Promise<void>;
}

export interface SnapTransport {
    startTurboSession: typeof startTurboSession;
    submitSnapVote: typeof submitSnapVote;
    submitSnapScore: typeof submitSnapScore;
    submitSnapRound: typeof submitSnapRound;
}

type SnapRoundResult =
    | { kind: 'landed'; completed: boolean; agreement: number | null; message: string }
    | { kind: 'stop'; reason: SnapStopReason; transient: boolean; unavailable: boolean };

type PlayableSnapSession = Exclude<TurboSession, { kind: 'classic' }>;
type SnapRoundSession = Extract<TurboSession, { kind: 'pair' | 'scored_pair' | 'ranked' }>;

interface SnapRoundDeps {
    transport: SnapTransport;
    isCancelled: () => boolean;
    now: () => number;
    pace: () => number;
    sleep: (ms: number) => Promise<void>;
}

const stoppedRound = (reason: SnapStopReason, transient = false, unavailable = false): SnapRoundResult => ({
    kind: 'stop',
    reason,
    transient,
    unavailable,
});

/**
 * Sleeps `ms` in slices of at most SNAP_CANCEL_POLL_MS so a stop is seen within one slice.
 *
 * @returns false when the stop flag was set, true when the wait ran its course
 */
const sleepUnlessCancelled = async (ms: number, deps: SnapRoundDeps): Promise<boolean> => {
    for (let left = ms; left > 0 && !deps.isCancelled(); left -= SNAP_CANCEL_POLL_MS) {
        await deps.sleep(Math.min(left, SNAP_CANCEL_POLL_MS));
    }
    return !deps.isCancelled();
};

const waitForSnapAnswer = (startedAt: number, clipDurationMs: number, deps: SnapRoundDeps): Promise<boolean> =>
    sleepUnlessCancelled(deps.pace() + clipDurationMs - (deps.now() - startedAt), deps);

type RacedJudgment<T> = { cancelled: true } | { cancelled: false; judged: T };

/**
 * Runs a judgment next to a watcher that looks at the stop flag every SNAP_CANCEL_POLL_MS. A stop that comes first
 * aborts the judgment's signal and returns at once; the abandoned judgment ends on its own and its failure is dropped.
 * The watcher ends as soon as the judgment settles.
 */
const raceCancellation = async <T>(
    work: (signal: AbortSignal) => Promise<T>,
    deps: SnapRoundDeps,
): Promise<RacedJudgment<T>> => {
    const controller = new AbortController();
    let settled = false;
    const judgment = work(controller.signal).finally(() => {
        settled = true;
    });
    judgment.catch(() => {});
    const result = judgment.then((judged): RacedJudgment<T> => ({ cancelled: false, judged }));
    const watcher = (async (): Promise<RacedJudgment<T>> => {
        while (!settled && !deps.isCancelled()) await deps.sleep(SNAP_CANCEL_POLL_MS);
        // The loop also ends when the judgment settled: that is its result, never a stop.
        return deps.isCancelled() ? { cancelled: true } : result;
    })();
    const first = await Promise.race([result, watcher]);
    if (first.cancelled) controller.abort();
    return first;
};

const isExplicitTooEarlyRefusal = (vote: SnapScoreResult): boolean =>
    !vote.ok && vote.serverAnswered && !vote.unclear && vote.tooEarly && !vote.sessionEnded && !vote.restartRequired;

const scoreRetryDelayMs = (vote: SnapScoreResult): number =>
    Math.min(SNAP_SCORE_RETRY_MAX_MS, Math.max(SNAP_SCORE_RETRY_MIN_MS, vote.retryAfterMs ?? SNAP_SCORE_RETRY_MIN_MS));

/** Sends one scored, pair or ranking answer, again only after an explicit too-early refusal, and reads the reply. */
const sendSnapAnswer = async (
    send: () => Promise<SnapScoreResult>,
    deps: SnapRoundDeps,
    landed: (vote: SnapScoreResult) => { agreement: number | null; message: string },
): Promise<SnapRoundResult> => {
    let vote = await send();
    for (let retry = 0; isExplicitTooEarlyRefusal(vote) && retry < SNAP_SCORE_RETRY_COUNT; retry++) {
        if (!(await sleepUnlessCancelled(scoreRetryDelayMs(vote), deps))) return stoppedRound('cancelled');
        vote = await send();
    }
    if (vote.unclear) return stoppedRound('vote-unclear');
    if (!vote.ok) return stoppedRound('request-failed', true);
    return { kind: 'landed', completed: vote.completed, ...landed(vote) };
};

const playSnapPhotoRound = async (
    sessionId: string,
    caption: string,
    image: SnapImage,
    token: string,
    modelAnswers: boolean,
    deps: SnapRoundDeps,
): Promise<SnapRoundResult> => {
    const startedAt = deps.now();
    let answer: SnapJudgment['answer'] = 'yes';
    let basis = 'no vision model';
    if (modelAnswers) {
        const raced = await raceCancellation((signal) => judgeSnapImage(caption, image, signal), deps);
        if (raced.cancelled) return stoppedRound('cancelled');
        if (!raced.judged) return stoppedRound('judge-failed', true);
        answer = raced.judged.answer;
        basis = `yes=${raced.judged.yesLogit.toFixed(2)} no=${raced.judged.noLogit.toFixed(2)}`;
    }
    if (!(await waitForSnapAnswer(startedAt, 0, deps))) return stoppedRound('cancelled');
    const vote = await deps.transport.submitSnapVote(sessionId, image.imageId, answer, token);
    if (vote.unclear) return stoppedRound('vote-unclear');
    if (vote.errorCode === SNAP_SESSION_DEAD || !vote.serverAnswered) return stoppedRound('request-failed', true);
    if (!vote.ok) return stoppedRound('request-failed', false, true);
    return {
        kind: 'landed',
        completed: vote.completed,
        agreement: vote.communityPct,
        message: `${answer} (${basis}) community=${vote.communityPct ?? 'n/a'}%`,
    };
};

/**
 * Judges one photo, or the sampled frames of one clip; null when it cannot be judged. A failure after a stop is not
 * logged.
 */
const judgeSnapMedia = async (
    media: SnapMedia,
    judge: (visual: SnapVisual) => Promise<number | null>,
    signal: AbortSignal,
): Promise<number | null> => {
    try {
        const visual =
            'mediaUrl' in media
                ? await platform().assets.videoFrames(
                      media.mediaUrl,
                      media.durationMs,
                      SNAP_SCORE_FRAME_POSITIONS,
                      signal,
                  )
                : media;
        return await judge(visual);
    } catch (error) {
        if (!signal.aborted) {
            logger.withCategory('turbo').warning(`Snap video judgment unavailable: ${String(error)}`, null);
        }
        return null;
    }
};

const playSnapScoreRound = async (
    sessionId: string,
    caption: string,
    maxScore: number,
    image: SnapScoreVideo,
    token: string,
    modelAnswers: boolean,
    deps: SnapRoundDeps,
): Promise<SnapRoundResult> => {
    const startedAt = deps.now();
    let score = maxScore;
    let basis = 'no vision model';
    if (modelAnswers) {
        const raced = await raceCancellation(
            (signal) => judgeSnapMedia(image, (visual) => judgeSnapQuality(caption, visual, maxScore, signal), signal),
            deps,
        );
        if (raced.cancelled) return stoppedRound('cancelled');
        if (raced.judged === null) return stoppedRound('judge-failed', true);
        score = raced.judged;
        basis = `score=${score}`;
    }
    if (!(await waitForSnapAnswer(startedAt, image.durationMs, deps))) return stoppedRound('cancelled');
    return sendSnapAnswer(
        () => deps.transport.submitSnapScore(sessionId, image.imageId, score, token),
        deps,
        (vote) => {
            const community = vote.communityAvg === null ? '' : ` community=${vote.communityAvg}`;
            return { agreement: null, message: `${score}/${maxScore} (${basis})${community}` };
        },
    );
};

/** One score per item of a pair or a set, judged one after another; null when an item cannot be judged. */
const judgeSnapItems = async (
    session: SnapRoundSession,
    { items, promptDescription }: SnapRound,
    signal: AbortSignal,
): Promise<number[] | null> => {
    const judge = (visual: SnapVisual): Promise<number | null> =>
        session.kind === 'scored_pair'
            ? judgeSnapQuality(
                  `${session.caption.slice(0, SNAP_CAPTION_MAX_CHARS)} ${promptDescription}`.trim(),
                  visual,
                  session.maxScore,
                  signal,
              )
            : judgeSnapFit(session.caption, promptDescription, visual, signal);
    const scores: number[] = [];
    for (const item of items) {
        if (signal.aborted) return null;
        const score = await judgeSnapMedia(item, judge, signal);
        if (score === null) return null;
        scores.push(score);
    }
    return scores;
};

/**
 * The answer that one score per item gives, and its wording for the log. A tie keeps the given order, so equal scores
 * pick the left photo of a pair and leave a set as it came.
 */
const snapRoundAnswer = (
    session: SnapRoundSession,
    { roundId, items }: SnapRound,
    scores: number[],
    decisionMs: number,
): { answer: SnapRoundAnswer; chosen: string } => {
    if (session.kind === 'scored_pair') {
        const [leftScore, rightScore] = scores;
        return {
            answer: { kind: 'scored_pair', pairId: roundId, leftScore, rightScore, decisionMs },
            chosen: `left=${leftScore} right=${rightScore} of ${session.maxScore}`,
        };
    }
    const order = scores.map((_, index) => index).sort((a, b) => scores[b] - scores[a]);
    if (session.kind === 'pair') {
        return {
            answer: { kind: 'pair', pairId: roundId, winnerImageId: items[order[0]].imageId, decisionMs },
            chosen: order[0] === 0 ? 'left' : 'right',
        };
    }
    const picked = session.rankingMode === 'best' ? order.slice(0, 1) : order;
    return {
        answer: { kind: 'ranked', setId: roundId, imageIds: picked.map((index) => items[index].imageId), decisionMs },
        chosen: `order ${picked.map((index) => index + 1).join(',')}`,
    };
};

const playSnapMultiRound = async (
    session: SnapRoundSession,
    round: SnapRound,
    token: string,
    modelAnswers: boolean,
    deps: SnapRoundDeps,
): Promise<SnapRoundResult> => {
    const startedAt = deps.now();
    // Without the model every item ties: the left photo, the maximum for both sides, or the given order.
    let scores = round.items.map(() => (session.kind === 'scored_pair' ? session.maxScore : 0));
    let basis = 'no vision model';
    if (modelAnswers) {
        const raced = await raceCancellation((signal) => judgeSnapItems(session, round, signal), deps);
        if (raced.cancelled) return stoppedRound('cancelled');
        if (!raced.judged) return stoppedRound('judge-failed', true);
        scores = raced.judged;
        basis = `scores=${scores.map((score) => score.toFixed(2)).join(' ')}`;
    }
    const clipDurationMs = round.items.reduce((sum, item) => sum + ('mediaUrl' in item ? item.durationMs : 0), 0);
    if (!(await waitForSnapAnswer(startedAt, clipDurationMs, deps))) return stoppedRound('cancelled');
    const decisionMs = Math.max(0, Math.round(deps.now() - startedAt));
    const { answer, chosen } = snapRoundAnswer(session, round, scores, decisionMs);
    return sendSnapAnswer(
        () => deps.transport.submitSnapRound(session.sessionId, answer, token),
        deps,
        ({ communityPct }) => ({
            agreement: communityPct,
            message: `${chosen} (${basis}) community=${communityPct ?? 'n/a'}%`,
        }),
    );
};

/** One player per round of the session, in the server's order. */
const snapRounds = (
    session: PlayableSnapSession,
    token: string,
    modelAnswers: boolean,
    deps: SnapRoundDeps,
): Array<() => Promise<SnapRoundResult>> => {
    if (session.kind === 'snap') {
        return session.images.map(
            (image) => () => playSnapPhotoRound(session.sessionId, session.caption, image, token, modelAnswers, deps),
        );
    }
    if (session.kind === 'score') {
        return session.images.map(
            (image: SnapScoreVideo) => () =>
                playSnapScoreRound(
                    session.sessionId,
                    session.caption,
                    session.maxScore,
                    image,
                    token,
                    modelAnswers,
                    deps,
                ),
        );
    }
    return session.rounds.map((round) => () => playSnapMultiRound(session, round, token, modelAnswers, deps));
};

/**
 * Plays (or resumes) the Snap game of one challenge. A withdrawn game, an unreadable question, and a confirmed photo
 * refusal mark the challenge unavailable. A missing model with `snapYesWithoutModel` off stops the
 * run without a request and marks nothing, so turning the setting on takes effect on the next pass. A failed
 * judgment, a failed or unusable session open, an answer request that got no response from the server and a session
 * that runs out of rounds are transient. Three zero-progress transient runs start a 15-minute automatic cooldown.
 */
const runSnapGame = async (
    challenge: Challenge,
    token: string,
    {
        isCancelled = () => false,
        now = Date.now,
        pace = () => getRandomDelay(SNAP_PACE_MIN_MS, SNAP_PACE_MAX_MS),
        sleep: wait = sleep,
        transport = { startTurboSession, submitSnapVote, submitSnapScore, submitSnapRound },
    }: SnapGameDeps = {},
): Promise<SnapGameResult> => {
    const log = logger.withCategory('turbo');
    const tag = logger.challengeTag(challenge);
    let total = 0;
    let answered = 0;
    const agreements: number[] = [];
    const stop = (stopReason: SnapStopReason, won = false): SnapGameResult => ({
        answered,
        total,
        meanAgreement: agreements.length > 0 ? agreements.reduce((sum, pct) => sum + pct, 0) / agreements.length : null,
        won,
        stopReason,
    });

    // A run that lands an answer has made progress and starts the count again; only one that landed none (or that
    // ran out of rounds) counts.
    const stopTransient = (stopReason: SnapStopReason, counts = answered === 0): SnapGameResult => {
        const key = String(challenge.id);
        if (!counts) {
            transientRuns.delete(key);
            clearSnapAutoCooldown(challenge.id);
            return stop(stopReason);
        }
        const runs = (transientRuns.get(key) ?? 0) + 1;
        if (runs >= SNAP_MAX_TRANSIENT_RUNS) {
            transientRuns.delete(key);
            startSnapAutoCooldown(challenge.id, now());
            log.warning(
                `${tag} Snap ended without an answer ${SNAP_MAX_TRANSIENT_RUNS} runs in a row; automatic play waits 15 minutes`,
                null,
            );
        } else {
            transientRuns.set(key, runs);
        }
        return stop(stopReason);
    };

    // The model answers every round. Without it, the setting gives the fixed answers; with it off nothing is asked of
    // the server, so the session stays untouched.
    const modelAnswers = await hasBundledModel();
    if (!modelAnswers && settings.getEffectiveSetting('snapYesWithoutModel', null) !== true) {
        log.debug(`${tag} Snap needs the vision model, which this build does not include`, null);
        return stop('no-model');
    }

    const session = await transport.startTurboSession(challenge.id, token);
    if (!session) {
        log.warning(`${tag} could not open a usable Snap session`, null);
        return stopTransient('request-failed');
    }
    if (session.kind === 'classic') {
        markSnapUnavailable(challenge.id);
        log.info(`${tag} GuruShots returned the classic game instead of Snap`, null);
        return stop('withdrawn');
    }

    const roundDeps: SnapRoundDeps = { isCancelled, now, pace, sleep: wait, transport };
    const rounds = snapRounds(session, token, modelAnswers, roundDeps);
    total = rounds.length;
    log.info(`${tag} Snap game: kind=${session.kind} rounds=${total}`, null);
    // Only a yes/no question has to be understood; the other kinds need no more than some text to judge against.
    if (modelAnswers && (session.kind === 'snap' ? !snapPrompts(session.caption) : session.caption.trim() === '')) {
        markSnapUnavailable(challenge.id);
        log.warning(
            `${tag} Snap question not understood: ${JSON.stringify(session.caption.slice(0, SNAP_CAPTION_MAX_CHARS))}`,
            null,
        );
        return stop('unparsed-caption');
    }

    const finishRound = (result: SnapRoundResult, index: number): SnapGameResult | null => {
        if (result.kind === 'stop') {
            if (result.unavailable) markSnapUnavailable(challenge.id);
            if (result.reason === 'vote-unclear') {
                log.warning(
                    `${tag} Snap answer ${index + 1}/${total} may have landed; the next run resumes from the server`,
                    null,
                );
            }
            return result.transient ? stopTransient(result.reason) : stop(result.reason);
        }
        answered++;
        transientRuns.delete(String(challenge.id));
        clearSnapAutoCooldown(challenge.id);
        if (result.agreement !== null) agreements.push(result.agreement);
        log.info(`${tag} Snap ${index + 1}/${total}: ${result.message}`, null);
        return result.completed ? stop('completed', true) : null;
    };
    for (const [offset, play] of rounds.slice(session.position).entries()) {
        if (isCancelled()) return stop('cancelled');
        const result = finishRound(await play(), session.position + offset);
        if (result) return result;
    }

    // Every round answered and no win reported: the server's count differs from the session's rounds.
    log.warning(`${tag} Snap session ran out of rounds without completing`, null);
    return stopTransient('request-failed', true);
};

const __resetSnapTransientRunsForTests = (): void => {
    transientRuns.clear();
};

export { runSnapGame, __resetSnapTransientRunsForTests };
