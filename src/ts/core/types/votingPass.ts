/**
 * Shapes of the voting pass's injected dependencies (services/votingOrchestrator.ts
 * runVotingPass, shared by strategies/real and mock/strategy.ts) and of the
 * per-challenge scenario step (services/scenarioRunner.ts). Type-only: nothing
 * here exists at runtime.
 *
 * The endpoint signatures are the real api/* and strategies/real ones; the mock
 * endpoints mirror them. They are declared as methods so the real and mock
 * implementations both fit (method parameters are checked bivariantly).
 */

import type { Challenge } from './gurushots';

/**
 * What one cycle of the voting loop runs. `full`: everything (the installation stage, the mission read, the join and claim
 * pre-steps, the voting pass, the post-close stage). `armed`: only the installation stage (its publication and account rules),
 * for a controller armed with the voting stages paused: no join, claim sweep, vote, power, submission or currency spend.
 */
export type CycleMode = 'full' | 'armed';
import type { getActiveChallenges as GetActiveChallenges } from '../strategies/real/activeChallenges';
import type { applyBoost as ApplyBoost } from '../strategies/real/applyBoost';
import type { runTurboGame as RunTurboGame } from '../strategies/real';
import type { getVoteImages as GetVoteImages, submitVotes as SubmitVotes } from '../api/voting';
import type { applyBoostToEntry as ApplyBoostToEntry } from '../api/boost';
import type { applyTurbo as ApplyTurbo } from '../api/turbo';
import type {
    getEligiblePhotos as GetEligiblePhotos,
    getEligiblePhotosWalk as GetEligiblePhotosWalk,
    getImageData as GetImageData,
    submitToChallenge as SubmitToChallenge,
} from '../api/submissions';
import type {
    getCurrentMemberProfile as GetCurrentMemberProfile,
    searchTagAutocomplete as SearchTagAutocomplete,
} from '../api/tags';
import type {
    getMyCompletedChallenges as GetMyCompletedChallenges,
    getMyMissions as GetMyMissions,
} from '../api/rewards';
import type { CurrencyPassDeps } from '../services/currencyAuto';
import type { createStateLedger as CreateScenarioStateLedger } from '../scenarioStateStore';
import type { EntryTracker } from '../services/newEntryTracker';
import type { EntryAgeLedger } from './stores';
import type { MissionNeeds } from '../services/missions';
import type { OperationRecord } from '../scenarios/runtime';

/** The endpoint set runVotingPass reads off `deps.api`. */
export interface VotingPassApi {
    getActiveChallenges(...args: Parameters<typeof GetActiveChallenges>): ReturnType<typeof GetActiveChallenges>;
    getVoteImages(...args: Parameters<typeof GetVoteImages>): ReturnType<typeof GetVoteImages>;
    submitVotes(
        ...args: Parameters<typeof SubmitVotes>
    ): Promise<Awaited<ReturnType<typeof SubmitVotes>> | VoteSubmissionOutcome>;
    applyBoost(...args: Parameters<typeof ApplyBoost>): ReturnType<typeof ApplyBoost>;
    applyBoostToEntry(...args: Parameters<typeof ApplyBoostToEntry>): ReturnType<typeof ApplyBoostToEntry>;
    applyTurbo(...args: Parameters<typeof ApplyTurbo>): ReturnType<typeof ApplyTurbo>;
    getEligiblePhotos(...args: Parameters<typeof GetEligiblePhotos>): ReturnType<typeof GetEligiblePhotos>;
    /** Optional: without it a chosen photo missing from the themed fetch is not looked for. */
    getEligiblePhotosWalk?(...args: Parameters<typeof GetEligiblePhotosWalk>): ReturnType<typeof GetEligiblePhotosWalk>;
    getImageData(...args: Parameters<typeof GetImageData>): ReturnType<typeof GetImageData>;
    submitToChallenge(...args: Parameters<typeof SubmitToChallenge>): ReturnType<typeof SubmitToChallenge>;
    runTurboGame(...args: Parameters<typeof RunTurboGame>): ReturnType<typeof RunTurboGame>;
    /** Optional: without the pair the themed photo search skips tag resolution. */
    getCurrentMemberProfile?(
        ...args: Parameters<typeof GetCurrentMemberProfile>
    ): ReturnType<typeof GetCurrentMemberProfile>;
    searchTagAutocomplete?(...args: Parameters<typeof SearchTagAutocomplete>): ReturnType<typeof SearchTagAutocomplete>;
    /**
     * Optional: the read-only list reads the scenario facts use (null when the read failed, a list, possibly empty,
     * when it was made). Without one, the facts that need it are unreadable.
     */
    getMyCompletedChallenges?(
        ...args: Parameters<typeof GetMyCompletedChallenges>
    ): ReturnType<typeof GetMyCompletedChallenges>;
    getMyMissions?(...args: Parameters<typeof GetMyMissions>): ReturnType<typeof GetMyMissions>;
}

export type VoteSubmissionOutcome = { outcome: 'confirmed' | 'blocked' | 'uncertain' };

export type ScenarioStateLedger = ReturnType<typeof CreateScenarioStateLedger>;

/** `deps.scenarios`: backs the user-defined scenarios. */
export interface ScenarioDeps {
    ledger: ScenarioStateLedger;
    /** False while another loop (the Android background service) owns scenarios. */
    enabled?: () => boolean;
    /** The cross-process lock of one challenge's rule steps; absent where one process runs them (mock mode). */
    lock?: (challengeId: string) => { ok: boolean; release: () => void; unavailable?: true };
}

/** runVotingPass's injected, strategy-specific behavior. */
export interface VotingPassDeps {
    api: VotingPassApi;
    /**
     * Real mode prunes stale per-challenge metadata; mock passes null. `pruneUnsafe` (the read dropped elements
     * that could not carry an identity) makes the cleanup skip whole: absence from that list is not "gone".
     */
    cleanupStaleMetadata: ((activeChallengeIds: string[], pruneUnsafe?: boolean) => boolean) | null;
    /** ms to wait between challenges. */
    interChallengeDelay: () => number;
    entryTracker?: EntryTracker | null;
    /** When each entry entered its challenge (the boost fresh-entry wait); omitted = never hold. */
    entryAges?: EntryAgeLedger | null;
    /** Backs the automatic key / swap / fill spends (services/currencyAuto.ts). */
    currency?: CurrencyPassDeps | null;
    scenarios?: ScenarioDeps | null;
    /** What the active missions still need (services/missions.ts); counted down as the pass lands them. */
    missions?: MissionNeeds | null;
    /** The cycle's record of what scenario actions and the normal automation already did, kept across the pre-steps and the pass. */
    operations?: OperationRecord;
    /** Headless Android refreshes server progress before spending a saved Turbo. */
    refreshMissionNeeds?: (() => Promise<MissionNeeds | null>) | null;
}

/** What a voting pass resolves with. `challenges` is the full active list this cycle fetched. */
export interface VotingPassResult {
    success: boolean;
    submissionOutcome?: 'blocked' | 'uncertain';
    message?: string;
    error?: string;
    challenges?: Challenge[];
}
