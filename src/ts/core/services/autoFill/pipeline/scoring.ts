/**
 * Fill pipeline, first stages: load the candidate library and score it.
 */

import { buildChosenCandidates, selectBlockEnrichmentSet } from '../../photoPicker';
import { enrichCandidates } from '../../photoStats';
import * as lexicon from '../../semantic/lexicon';
import { resolveSemanticScores, resolveIgnoreWords, fetchCandidatesForChallenge } from '../candidates';
import { swappedOutIdsForUsage } from '../challengeState';
import { makeFallbackLogger } from '../fillLogging';
import type { Challenge } from '../../../types/gurushots';
import type {
    ChosenPick,
    IgnoreWords,
    LibraryUsage,
    PickerPhoto,
    ScoredCandidate,
    SemanticScoreMap,
} from '../../../types/photoPicker';
import type { FetchErrorResult, RankDeps } from '../../../types/autoFill';
import { errorMessage } from '../../../errorMessage';

/**
 * First half of the fill pipeline: fetch the candidate library for a challenge
 * and score it semantically. Shared by runFillAttempt, the photo suggestions and
 * rankCandidatesForChallenge so a swap ranks photos exactly the way a fill
 * does. `walkedUnfiltered` says the fetch already read the whole unfiltered
 * library, which the chosen-photos lookup (addMissedChosen) uses to know there
 * is nothing left to find.
 */
const loadFillCandidates = async ({
    label,
    challenge,
    token,
    deps,
    mustIncludeTags,
    shouldIncludeTags,
    usage,
    trackReads = false,
    logLabel,
}: {
    label: string;
    challenge: Challenge;
    token: string;
    deps: RankDeps;
    mustIncludeTags: readonly string[] | null;
    shouldIncludeTags: readonly string[] | null;
    usage?: LibraryUsage;
    /** Ask the fetch whether any read stopped early (`incomplete` on the result); only the read-only scan asks. */
    trackReads?: boolean;
    /** The label the fetch's own log lines carry (the scan's, so they are not taken for a fill's). */
    logLabel?: string;
}): Promise<
    | FetchErrorResult
    | {
          status: 'loaded';
          eligible: PickerPhoto[];
          semanticScores: SemanticScoreMap | null;
          ignoreWords: IgnoreWords;
          walkedUnfiltered: boolean;
          /** Some read of the library stopped early or failed, so `eligible` may lack photos it holds (only when tracked). */
          incomplete: boolean;
      }
> => {
    const { logger } = deps;
    // One lookup for the whole fill — see resolveIgnoreWords for why it is not
    // threaded in from each caller like the tag settings are.
    const ignoreWords = resolveIgnoreWords(deps.settings, challenge);
    // The fetch's eligibility decisions are swapped-aware (an all-swapped-out
    // themed result falls back to the unfiltered walk); swap usage reads none,
    // since the swap picker may swap a swapped-out photo back in.
    const excludeIds = swappedOutIdsForUsage(challenge, usage);

    let eligible;
    const trace: { walkedUnfiltered: boolean; readFailed?: boolean; truncated?: boolean } = {
        walkedUnfiltered: false,
        ...(trackReads ? { readFailed: false, truncated: false } : {}),
    };
    try {
        eligible = await fetchCandidatesForChallenge(
            challenge,
            token,
            { mustIncludeTags, shouldIncludeTags, ignoreWords },
            // The whole deps bundle, so a dep added upstream reaches this path
            // (auto-fill, emergency fill and manual fill alike) unnamed.
            { ...deps, usage, trace, excludeIds, ...(logLabel ? { logLabel } : {}) },
        );
    } catch (error) {
        logger
            .withCategory('autoSubmit')
            .warning(
                `${label}: failed to fetch eligible photos for ${logger.challengeTag(challenge)}: ${errorMessage(error) || error}`,
                null,
            );
        return { status: 'fetch-error', error };
    }

    // Score once and reuse for every picker call in this fill (the emergency
    // probe and its actual pick rank the same eligible set, so they must see
    // the same map).
    const semanticScores = await resolveSemanticScores(challenge, eligible, { ...deps, ignoreWords });
    return {
        status: 'loaded',
        eligible,
        semanticScores,
        ignoreWords,
        walkedUnfiltered: trace.walkedUnfiltered,
        incomplete: trace.readFailed === true || trace.truncated === true,
    };
};

/**
 * Second half of the fill pipeline: build the scored candidate list and enrich
 * the contested ones with real stats. Returns the FULL scored pool —
 * finalizePick (which truncates to wantCount) is the caller's job.
 *
 * With `chosen` the pool is split into the user's chosen block and the rest
 * (see buildChosenCandidates), and enrichment runs per block; `chosenIds`
 * names the chosen block for finalizePick, verifyFillPick and the logging, and
 * `orderedIds` is that block in the list's order. When the pick goes by that order
 * (`chosen.inOrder`) the chosen block is not ranked, so it is not enriched either.
 * Without `chosen` the pool is ranked as one block, with no preference.
 */
const scoreFillCandidates = async ({
    label,
    challenge,
    token,
    deps,
    eligible,
    semanticScores,
    ignoreWords,
    wantCount,
    mustIncludeTags,
    shouldIncludeTags,
    submitWithoutTagMatch,
    chosen,
    scan = false,
}: {
    label: string;
    challenge: Challenge;
    token: string;
    deps: RankDeps;
    eligible: PickerPhoto[];
    semanticScores: SemanticScoreMap | null;
    ignoreWords: IgnoreWords;
    wantCount: number;
    mustIncludeTags: readonly string[] | null;
    shouldIncludeTags: readonly string[] | null;
    submitWithoutTagMatch: boolean | undefined;
    chosen: ChosenPick | null;
    scan?: boolean;
}): Promise<{
    scored: ScoredCandidate[];
    contested: PickerPhoto[];
    contestedIds: Set<string>;
    chosenIds: ReadonlySet<string> | null;
    orderedIds: readonly string[];
}> => {
    const { logger } = deps;
    // The picker tokenises the title in compound mode, which reads the
    // lexicon's table (see abstractTitleWords) — load it before scoring. Never
    // rejects, and is cached after the first load.
    await lexicon.isAvailable();
    const { scored, chosenIds, orderedIds } = buildChosenCandidates(challenge, eligible, {
        mustIncludeTags,
        shouldIncludeTags,
        submitWithoutTagMatch,
        semanticScores,
        ignoreWords,
        onFallback: makeFallbackLogger(label, challenge, logger),
        chosen,
    });

    if (scan) return { scored, contested: [], contestedIds: new Set<string>(), chosenIds, orderedIds };

    // Stat enrichment. selectEnrichmentSet returns the candidates still
    // competing for the last slot after the theme tiers — i.e. exactly the set
    // whose order the popularity tiers decide. It is empty whenever the theme
    // settled things, so a clean match costs no extra requests.
    const contested = selectBlockEnrichmentSet(scored, wantCount, chosenIds, chosen?.inOrder === true);
    const contestedIds = new Set(contested.map((photo) => String(photo.id)));
    if (contested.length > 0) {
        // Mock ids must not land in the real photo-stats cache — same rule as
        // the get-photo-stats handler's `persist: !mock`. Absent settings read
        // as real mode, so the default behaviour is unchanged.
        const enriched = await enrichCandidates(contested, token, {
            ...deps,
            persist: deps.settings?.getSetting?.('mock') !== true,
        });
        const statsById = new Map(enriched.map((photo) => [String(photo.id), photo]));
        for (const entry of scored) {
            const fresh = statsById.get(String(entry.id));
            if (!fresh) continue;
            entry.statsKnown = fresh.statsKnown === true;
            if (entry.statsKnown) {
                // enrichCandidates only marks statsKnown on entries whose three
                // fields it has already coerced to finite non-negative integers.
                entry.votes = fresh.votes as number;
                entry.views = fresh.views as number;
                entry.achievementCount = fresh.achievementCount as number;
            }
        }
    }
    return { scored, contested, contestedIds, chosenIds, orderedIds };
};

export { loadFillCandidates, scoreFillCandidates };
