/**
 * Photo submit — the card's manual +1 / +N path: one or all missing slots in a single
 * request, ignoring the autoSubmit toggle and the schedule.
 */

import { resetPassState as resetPhotoStatsPassState } from '../photoStats';
import { getSlotsRemaining } from './challengeState';
import { enteredIds } from './chosenPhotos';
import { describeSubmitFailure } from './fillLogging';
import { runFillAttempt } from './pipeline';

import type { Challenge } from '../../types/gurushots';
import type { FillDeps } from '../../types/autoFill';
import { errorMessage } from '../../errorMessage';
import { CHOSEN_PHOTO_ID_RE, MAX_CHOSEN_PHOTOS } from '../../settings/limits';

/**
 * Manual submit (the card's +1 / +N buttons). Submits one or all missing slots in a
 * single request. Ignores the autoSubmit toggle and the spacing math,
 * but still honors mustIncludeTags / shouldIncludeTags so the tag
 * rules mean the same thing whether triggered by the user or the
 * scheduler.
 *
 * @param deps - settings is required in production (the IPC handler always
 *   passes it); it is optional only so failure-path unit tests can omit it,
 *   in which case tag rules degrade to "no filter".
 */
const fillChallengeNow = async (
    challenge: Challenge,
    token: string,
    mode: 'one' | 'all',
    deps: FillDeps,
): Promise<{ success: boolean; submitted: number; skipped: number; error?: string }> => {
    const { settings, logger } = deps;
    const challengeId = challenge?.id;
    if (challengeId === undefined || challengeId === null) {
        return { success: false, submitted: 0, skipped: 0, error: 'Invalid challenge' };
    }

    const slotsRemaining = getSlotsRemaining(challenge);
    if (slotsRemaining <= 0) {
        return { success: true, submitted: 0, skipped: 0 };
    }

    // A manual +1 / +N submit is its own operation, not part of a voting pass, so it
    // gets a fresh photo-stats budget and failure breaker. Without this an
    // earlier background pass that tripped the breaker would silently deny stat
    // enrichment to every manual submit until the next pass happened to reset it.
    resetPhotoStatsPassState();

    // settings is optional for fillChallengeNow — unit tests for failure
    // paths invoke without it. The production IPC handler always
    // passes settings, so this branch firing in real runs would mean a
    // caller forgot to wire deps; emit a debug line so it's observable.
    let mustIncludeTags = null;
    let shouldIncludeTags = null;
    let submitWithoutTagMatch; // undefined → picker treats as default (true)
    if (settings) {
        mustIncludeTags = settings.getEffectiveTagSetting('mustIncludeTags', challenge);
        shouldIncludeTags = settings.getEffectiveTagSetting('shouldIncludeTags', challenge);
        submitWithoutTagMatch = settings.getEffectiveSetting('submitWithoutTagMatch', String(challengeId));
    } else {
        logger
            .withCategory('autoSubmit')
            .debug(
                `manualFill: settings module not provided to fillChallengeNow for ${logger.challengeTag(challenge)}; tag rules will not apply`,
                null,
            );
    }

    const attempt = await runFillAttempt({
        label: 'manualFill',
        challenge,
        token,
        deps,
        wantCount: mode === 'all' ? slotsRemaining : 1,
        mustIncludeTags,
        shouldIncludeTags,
        submitWithoutTagMatch,
        // No onRefreshed hook: a manual submit is explicit user intent acting on
        // the state the user is looking at — it never ran the pre-submit live
        // re-check, and keeps not running it.
        onEmptyPick: (eligible) => {
            // When the "must include" filter is active and there were photos to
            // consider, it's the most likely reason nothing was picked — say so,
            // otherwise the user sees a generic message and can't tell their own
            // tag filter is the cause.
            const mustActive = Array.isArray(mustIncludeTags) && mustIncludeTags.length > 0;
            const hadCandidates = Array.isArray(eligible) && eligible.length > 0;
            const error =
                mustActive && hadCandidates
                    ? 'No photos matched the Must Include Tags filter'
                    : 'No eligible photos found';
            logger
                .withCategory('autoSubmit')
                .info(`manualFill: ${error.toLowerCase()} for ${logger.challengeTag(challenge)}`, null);
            return error;
        },
    });
    if (attempt.status === 'fetch-error') {
        return {
            success: false,
            submitted: 0,
            skipped: slotsRemaining,
            error: errorMessage(attempt.error) || 'Failed to fetch photos',
        };
    }
    if (attempt.status === 'no-pick') {
        // onEmptyPick above always answers with a string.
        return { success: false, submitted: 0, skipped: slotsRemaining, error: attempt.detail as string };
    }
    if (attempt.status === 'submit-rejected') {
        // A refusal body is the server's answer: the submit did not land, and
        // its reason is shown.
        return {
            success: false,
            submitted: 0,
            skipped: slotsRemaining,
            error: `Submit rejected: ${attempt.reason}`,
        };
    }
    if (attempt.status === 'submit-unanswered') {
        // No body came back, so the request may have landed. It answers the
        // shared 'submit-unclear' code: the card says the photos may be in and
        // refreshes, instead of denying a submit that may have gone through.
        return { success: false, submitted: 0, skipped: slotsRemaining, error: 'submit-unclear' };
    }
    if (attempt.status !== 'submitted') {
        // Only 'submit-threw' can reach here — a manual submit wires no probe,
        // pick-guard, or refresh hook, so those statuses cannot occur. A throw
        // also leaves the request's fate unknown (it may have landed), so it
        // answers the same 'submit-unclear' code; runFillAttempt logged the error.
        return { success: false, submitted: 0, skipped: slotsRemaining, error: 'submit-unclear' };
    }

    // No reflectNewEntry here: a manual submit has always left the local challenge
    // object untouched (the GUI re-fetches state after the IPC call returns).
    logger
        .withCategory('autoSubmit')
        .success(`manualFill: submitted ${attempt.picked.length} entries for ${logger.challengeTag(challenge)}`, null);
    return {
        success: true,
        submitted: attempt.picked.length,
        skipped: Math.max(0, slotsRemaining - attempt.picked.length),
    };
};

/** What submitPickedPhotos answers: how many photos went in, or why none were sent or none are known to have gone in. */
type SubmitPickedResult =
    | { success: true; submitted: number }
    | {
          success: false;
          submitted: 0;
          /** `submit-unclear`: the request may have landed (no answer, or it threw). */
          error: 'not-enough-slots' | 'already-entered' | 'submit-rejected' | 'submit-unclear';
      };

/**
 * Manual submit of photos the user picked (GUI "Pick…"). Sends exactly those
 * ids in one request: no ranking, no tag rules, no Chosen Photos settings, and
 * none of the Chosen Photos refusal memory is touched. It refuses a pick that
 * no longer fits (fewer open slots than photos) or that holds a photo already
 * entered, without sending anything.
 *
 * The request and outcome lines name only the count and the challenge, never the photo ids. A rejection
 * logs the server's own reason, the way auto-fill does.
 */
const submitPickedPhotos = async (
    challenge: Challenge,
    token: string,
    imageIds: string[],
    deps: Pick<FillDeps, 'logger' | 'submitToChallenge'>,
): Promise<SubmitPickedResult> => {
    const { logger, submitToChallenge } = deps;
    const log = logger.withCategory('autoSubmit');
    const tag = logger.challengeTag(challenge);

    const slotsRemaining = getSlotsRemaining(challenge);
    if (slotsRemaining < imageIds.length) {
        log.info(`manualFill: ${imageIds.length} picked photos but only ${slotsRemaining} open slots for ${tag}`, null);
        return { success: false, submitted: 0, error: 'not-enough-slots' };
    }
    const entered = enteredIds(challenge);
    if (imageIds.some((id) => entered.has(id))) {
        log.info(`manualFill: a picked photo is already entered in ${tag}`, null);
        return { success: false, submitted: 0, error: 'already-entered' };
    }

    try {
        const result = await submitToChallenge(challenge.id, imageIds, token);
        if (result && result.ok) {
            log.success(`manualFill: submitted ${imageIds.length} picked entries for ${tag}`, null);
            return { success: true, submitted: imageIds.length };
        }
        if (result?.raw) {
            const reason = describeSubmitFailure(result.raw);
            log.warning(`manualFill: submit rejected for ${tag}: ${reason}`, null);
            return { success: false, submitted: 0, error: 'submit-rejected' };
        }
        // No body at all is "no answer", not a refusal: the request may have landed.
        log.warning(`manualFill: submit got no answer for ${tag}`, null);
        return { success: false, submitted: 0, error: 'submit-unclear' };
    } catch (error) {
        log.warning(`manualFill: submit threw for ${tag}: ${errorMessage(error) || error}`, null);
        return { success: false, submitted: 0, error: 'submit-unclear' };
    }
};

/** A pick contains distinct library IDs. Iteration also rejects holes in sparse arrays. */
const isPickedIds = (imageIds: unknown): imageIds is string[] => {
    if (!Array.isArray(imageIds) || imageIds.length < 1 || imageIds.length > MAX_CHOSEN_PHOTOS) return false;
    for (const id of imageIds) {
        if (typeof id !== 'string' || !CHOSEN_PHOTO_ID_RE.test(id)) return false;
    }
    return new Set(imageIds).size === imageIds.length;
};

export { fillChallengeNow, isPickedIds, submitPickedPhotos };
