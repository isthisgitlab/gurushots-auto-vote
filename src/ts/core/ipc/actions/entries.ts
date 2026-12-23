import * as settings from '../../settings';
import { errorResult } from '../errorResult';
import { isIdArg } from '../isIdArg';
import * as logger from '../../logger';
import * as apiFactory from '../../apiFactory';
import * as auth from '../../services/auth';
import * as autoFill from '../../services/autoFill';
import { dropContext } from '../../services/libraryCache';
import { fetchUpcoming } from '../../services/discoverChallenges';
import { findActiveChallenge, findActionableChallenge } from '../../services/findActiveChallenge';
import { isMarkedChallenge } from '../../challengeMarks';
import { CHOSEN_PHOTO_ID_RE, MAX_CHOSEN_PHOTOS, MAX_SUGGEST_EXCLUDE } from '../../settings/limits';
import { isPickedIds } from '../../services/autoFill/manualFill';
import { sanitizeForLog, refuseInvalidArgs, isUsageArg, fetchLiveChallenge, liveRefusalError } from './shared';
import { mapPhoto } from './library';

import type { IpcReplyFn } from '../invokeHandler';
import type { ActiveChallengesResponse } from '../../types/gurushots';
import type { LibraryUsage, PhotoSuggestionSource } from '../../types/photoPicker';

type PhotoStrategy = Pick<
    apiFactory.ApiStrategy,
    | 'getActiveChallenges'
    | 'getMemberChallenges'
    | 'getEligiblePhotos'
    | 'getEligiblePhotosWalk'
    | 'getImageData'
    | 'getCurrentMemberProfile'
    | 'searchTagAutocomplete'
    | 'getLibrarySuggestedIds'
    | 'submitToChallenge'
>;
type AuthorizePhotos = (
    label: string,
) => { ok: true; token: string; strategy: PhotoStrategy } | { ok: false; response: { success: false; error: string } };

const authorizePhotos: AuthorizePhotos = (label) => {
    const guard = auth.requireAuthToken(label);
    return guard.ok ? { ...guard, strategy: apiFactory.getApiStrategy() } : guard;
};

const suggestGuruShots = async (
    strategy: Pick<PhotoStrategy, 'getLibrarySuggestedIds' | 'getEligiblePhotosWalk' | 'getCurrentMemberProfile'>,
    token: string,
    challengeId: string | number,
    usage: LibraryUsage | undefined,
) => {
    // GuruShots' own list for this challenge, joined or not, read from the library endpoint.
    const suggested = await strategy.getLibrarySuggestedIds(challengeId, token, usage);
    if (suggested === null) return { success: false as const, error: 'fetch-failed' as const };
    const ids = [...new Set(suggested.filter((id) => CHOSEN_PHOTO_ID_RE.test(id)))].slice(0, MAX_CHOSEN_PHOTOS);
    if (ids.length === 0) return { success: false as const, error: 'no-gs-suggestions' as const };
    const requested = new Set(ids);
    let walk;
    try {
        walk = await strategy.getEligiblePhotosWalk(challengeId, token, {
            usage,
            skip: (photo) => !requested.has(String(photo.id)),
            maxKept: ids.length,
        });
    } catch {
        return { success: false as const, error: 'fetch-failed' as const };
    }
    if (walk.stop === 'failed') return { success: false as const, error: 'fetch-failed' as const };
    const found = new Map(walk.items.map((photo) => [String(photo.id), photo]));
    if (walk.truncated && found.size < ids.length) {
        return { success: false as const, error: 'gs-suggestions-incomplete' as const };
    }
    const photos = ids.flatMap((id) => {
        const photo = found.get(id);
        return photo?.permission?.allowed === true ? [mapPhoto(photo)] : [];
    });
    if (photos.length === 0) return { success: false as const, error: 'no-gs-suggestions' as const };
    const memberId = await autoFill.resolveMemberId(token, strategy.getCurrentMemberProfile, logger, 'suggest');
    return { success: true as const, source: 'gurushots' as const, memberId, photos, statsLimited: false };
};

/**
 * Map a fillChallengeNow result to the handler's reply.
 */
const fillResponse = (result: { success: boolean; submitted: number; skipped: number; error?: string }) => ({
    success: result.success === true,
    submitted: result.submitted,
    skipped: result.skipped,
    error: result.error,
    message: result.success ? `Submitted ${result.submitted} entr${result.submitted === 1 ? 'y' : 'ies'}` : undefined,
});

// Manual fill of empty challenge entries on demand. mode = 'one' fills
// a single slot with the best-ranked eligible photo; mode = 'all' fills
// every empty slot in one batch. Bypasses both the autoSubmit toggle and
// the spacing math — manual click is explicit user intent.
/**
 * @param mode - anything other than `'all'` means `'one'`.
 */
const createFillChallengeNow = (authorize: AuthorizePhotos) =>
    (async (event: unknown, challengeId: string | number, mode: 'one' | 'all') => {
        if (!isIdArg(challengeId)) return refuseInvalidArgs('autoSubmit', 'fill-challenge-now');
        const safeChallengeId = sanitizeForLog(challengeId);
        const safeMode = mode === 'all' ? 'all' : 'one';
        try {
            logger
                .withCategory('autoSubmit')
                .info(`📝 Manual fill request: Challenge=${safeChallengeId}, Mode=${safeMode}`, null);
            const guard = authorize('manual fill');
            if (!guard.ok) return guard.response;

            const { strategy } = guard;
            const live = await fetchLiveChallenge(strategy, guard.token, challengeId);
            if ('refused' in live) {
                return liveRefusalError(live.refused);
            }
            const liveChallenge = live.challenge;

            try {
                const result = await autoFill.fillChallengeNow(liveChallenge, guard.token, safeMode, {
                    settings,
                    logger,
                    getEligiblePhotos: strategy.getEligiblePhotos,
                    getEligiblePhotosWalk: strategy.getEligiblePhotosWalk,
                    getImageData: strategy.getImageData,
                    submitToChallenge: strategy.submitToChallenge,
                    searchTagAutocomplete: strategy.searchTagAutocomplete,
                    getCurrentMemberProfile: strategy.getCurrentMemberProfile,
                });
                return fillResponse(result);
            } finally {
                // Whatever the fill came to, which photos this challenge accepts may have changed.
                dropContext(challengeId);
            }
        } catch (error) {
            logger.withCategory('autoSubmit').error('Error handling fill-challenge-now request:', error);
            return errorResult(error, 'Failed to submit photos');
        }
    }) satisfies IpcReplyFn;

const handleFillChallengeNow = createFillChallengeNow(authorizePhotos);

/** Whether `ids` is a plausible exclude list: at most MAX_SUGGEST_EXCLUDE ids of the shape a library photo has (may be empty). */
const isExcludeIds = (ids: unknown): ids is string[] => {
    if (!Array.isArray(ids) || ids.length > MAX_SUGGEST_EXCLUDE) return false;
    for (let i = 0; i < ids.length; i++) {
        const id: unknown = ids[i];
        if (typeof id !== 'string' || !CHOSEN_PHOTO_ID_RE.test(id)) return false;
    }
    return true;
};

// Challenges with a picked-photos submit running, by id: a second submit for one of them is turned away
// instead of racing the first (the live re-read cannot see a submit that has not landed yet).
const submitsInFlight = new Set<string>();

// Manual submit of exactly the photos the user picked on the challenge card. Unlike
// fill-challenge-now nothing is ranked or filtered: the ids go to the challenge as
// given, after a check that they still fit the open slots.
const handleSubmitPickedPhotos = (async (event: unknown, challengeId: string | number, imageIds: string[]) => {
    if (!isIdArg(challengeId) || !isPickedIds(imageIds)) return refuseInvalidArgs('autoSubmit', 'submit-picked-photos');
    const inFlightKey = String(challengeId);
    const safeChallengeId = sanitizeForLog(challengeId);
    if (submitsInFlight.has(inFlightKey)) {
        logger
            .withCategory('autoSubmit')
            .info(`📝 Manual pick request refused: a submit for Challenge=${safeChallengeId} is already running`, null);
        return { success: false as const, error: 'submit-busy' };
    }
    submitsInFlight.add(inFlightKey);
    try {
        logger
            .withCategory('autoSubmit')
            .info(`📝 Manual pick request: Challenge=${safeChallengeId}, Photos=${imageIds.length}`, null);
        const guard = auth.requireAuthToken('manual pick');
        if (!guard.ok) return guard.response;

        const strategy = apiFactory.getApiStrategy();
        const live = await fetchLiveChallenge(strategy, guard.token, challengeId);
        if ('refused' in live) {
            return liveRefusalError(live.refused);
        }
        const liveChallenge = live.challenge;

        try {
            return await autoFill.submitPickedPhotos(liveChallenge, guard.token, imageIds, {
                logger,
                submitToChallenge: strategy.submitToChallenge,
            });
        } finally {
            // Whatever the submit came to (even an unclear answer), which photos this challenge accepts may have changed.
            dropContext(challengeId);
        }
    } catch (error) {
        logger.withCategory('autoSubmit').error('Error handling submit-picked-photos request:', error);
        return errorResult(error, 'Failed to submit photos');
    } finally {
        submitsInFlight.delete(inFlightKey);
    }
}) satisfies IpcReplyFn;

// A photo-suggestions ranking is running (one per process: the CLI, the web shell and every window share it).
let suggestRunning = false;

/**
 * The top photos the scheduled auto-fill's rules favour for a challenge, best first, submitting nothing (the
 * Pick… "Auto" button and `list-photos --suggest`). It is a ranking under those rules, not a replay of the
 * next fill. One ranking at a time answers `suggest-busy` to the rest.
 *
 * @param usage - what the eligibility is read for: `'submit'` (the default) is entering the challenge, `'swap'`
 *   is replacing an entry's photo (the swap picker's Auto).
 * @param exclude - ids an earlier answer named: the ranking runs on the rest, so a second press pages on to the
 *   next-best. When nothing is left to rank the answer is `no-more-suggestions`.
 *
 * Failures are `{ success: false, error: <fixed code> }` and never carry raw text.
 */
const createSuggestPhotos = (authorize: AuthorizePhotos) =>
    (async (
        event: unknown,
        challengeId: string | number,
        usage?: LibraryUsage,
        exclude?: string[],
        source?: PhotoSuggestionSource,
    ) => {
        if (
            !isIdArg(challengeId) ||
            (usage !== undefined && !isUsageArg(usage)) ||
            (exclude !== undefined && !isExcludeIds(exclude)) ||
            (source !== undefined && source !== 'auto' && source !== 'gurushots')
        ) {
            return refuseInvalidArgs('autoSubmit', 'suggest-photos');
        }
        const log = logger.withCategory('autoSubmit');
        if (suggestRunning) {
            log.info('📝 Photo suggestions refused: a ranking is already running', null);
            return { success: false as const, error: 'suggest-busy' as const };
        }
        suggestRunning = true;
        try {
            log.info(
                `📝 Photo suggestions request: Challenge=${sanitizeForLog(challengeId)}, Excluded=${exclude?.length ?? 0}`,
                null,
            );
            const guard = authorize('photo suggestions');
            if (!guard.ok) return guard.response;

            const { strategy } = guard;
            const response: ActiveChallengesResponse | null = await strategy.getActiveChallenges(guard.token);
            if (source === 'gurushots' && (!response || response.fetchFailed)) {
                return { success: false as const, error: 'fetch-failed' as const };
            }
            const live = findActionableChallenge(response, challengeId);
            // A MARKED challenge never falls through to the open list: the refusal
            // is the answer, not a miss. A data-incomplete that comes from absence
            // on a prune-unsafe read is different — a Discover row is un-joined, so
            // it was never in the active list to begin with, and it resolves from
            // the open/upcoming lists like any miss.
            if (
                'refused' in live &&
                live.refused === 'data-incomplete' &&
                isMarkedChallenge(findActiveChallenge(response?.challenges, challengeId))
            ) {
                return liveRefusalError(live.refused);
            }
            // The ranking reads the challenge's own settings: an active challenge whose scenario settings are
            // unavailable is refused, not ranked on inherited values.
            if ('challenge' in live && settings.scenarioSubjectAvailable(challengeId) === false) {
                return liveRefusalError('scenario-unavailable');
            }
            // A Discover row's challenge is un-joined; it resolves from the open/upcoming lists and still ranks —
            // the same library read the join flow makes. A failed list read is indistinguishable from a miss and
            // answers challenge-ended (pre-existing conflation, kept).
            let fromDiscover = false;
            let challenge = 'challenge' in live ? live.challenge : null;
            if (!challenge) {
                const open = await strategy.getMemberChallenges(guard.token, 'open');
                challenge = findActiveChallenge(open, challengeId);
                if (!challenge) {
                    challenge = findActiveChallenge(
                        await fetchUpcoming(guard.token, strategy.getMemberChallenges),
                        challengeId,
                    );
                }
                fromDiscover = challenge !== null;
            }
            if (!challenge) return { success: false as const, error: 'challenge-ended' as const };

            if (source === 'gurushots') return await suggestGuruShots(strategy, guard.token, challengeId, usage);

            const result = await autoFill.suggestFillPhotos(
                challenge,
                guard.token,
                {
                    settings,
                    logger,
                    getEligiblePhotos: strategy.getEligiblePhotos,
                    getEligiblePhotosWalk: strategy.getEligiblePhotosWalk,
                    getImageData: strategy.getImageData,
                    searchTagAutocomplete: strategy.searchTagAutocomplete,
                    getCurrentMemberProfile: strategy.getCurrentMemberProfile,
                },
                undefined,
                { usage, exclude: new Set(exclude), ignoreOnly: fromDiscover },
            );
            if (result.status === 'fetch-error') return { success: false as const, error: 'fetch-failed' as const };
            if (result.status !== 'suggested') return { success: false as const, error: result.status };
            // An id that is not a safe token could never be stored in a list, so it is not offered.
            const photos = result.photos.filter((photo) => CHOSEN_PHOTO_ID_RE.test(String(photo.id))).map(mapPhoto);
            if (photos.length === 0) {
                const error = exclude?.length ? ('no-more-suggestions' as const) : ('no-eligible' as const);
                return { success: false as const, error };
            }
            const memberId = await autoFill.resolveMemberId(
                guard.token,
                strategy.getCurrentMemberProfile,
                logger,
                'suggest',
            );
            return { success: true as const, memberId, photos, statsLimited: result.statsLimited };
        } catch (error) {
            // The reply is a fixed code: what went wrong goes to the log only.
            log.error('Error handling suggest-photos request:', error);
            return { success: false as const, error: 'suggest-failed' as const };
        } finally {
            suggestRunning = false;
        }
    }) satisfies IpcReplyFn;

const handleSuggestPhotos = createSuggestPhotos(authorizePhotos);

export const buildPhotoTools = (authorize: AuthorizePhotos) => ({
    'fill-challenge-now': createFillChallengeNow(authorize),
    'suggest-photos': createSuggestPhotos(authorize),
});

const logBoostRequest = (message: string) => logger.withCategory(logger.CATEGORIES.VOTING).info(message, null);

const handleApplyBoostToEntry = (async (event: unknown, challengeId: string | number, imageId: string) => {
    if (!isIdArg(challengeId) || !isIdArg(imageId)) return refuseInvalidArgs('voting', 'apply-boost-to-entry');
    // Sanitize before logging (matches the sibling turbo/fill handlers) —
    // these args can be arbitrary user input via the CLI `boost --image=`.
    const safeChallengeId = sanitizeForLog(challengeId);
    const safeImageId = sanitizeForLog(imageId);
    try {
        logBoostRequest(`🚀 Apply boost to entry request: Challenge=${safeChallengeId}, Image=${safeImageId}`);

        const guard = auth.requireAuthToken('boost');
        if (!guard.ok) return guard.response;

        const strategy = apiFactory.getApiStrategy();

        logBoostRequest(`🚀 Applying boost to entry: Challenge=${safeChallengeId}, Image=${safeImageId}`);
        const result = await strategy.applyBoostToEntry(challengeId, imageId, guard.token);

        if (result) {
            logger.withCategory('voting').success('✅ Boost applied successfully');
            return { success: true as const, message: 'Boost applied successfully' };
        }
        logger.withCategory('voting').warning('❌ Failed to apply boost', null);
        return { success: false as const, error: 'Failed to apply boost' };
    } catch (error) {
        logger.withCategory('voting').error('Error applying boost to entry:', error);
        return errorResult(error, 'Failed to apply boost');
    }
}) satisfies IpcReplyFn;

export { handleFillChallengeNow, handleSubmitPickedPhotos, handleSuggestPhotos, handleApplyBoostToEntry };
