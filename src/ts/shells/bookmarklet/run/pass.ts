import { selectBallot } from '../../../core/voting/ballotSelector';

import type { ActiveChallengesResponse, Challenge, VoteImagesResponse } from '../../../core/types/gurushots';
import type { VotingPassApi, VotingPassDeps } from '../../../core/types/votingPass';
import type { SubmissionOutcome } from './controller';

export interface PassPage<Snapshot> {
    challenges(): Promise<ActiveChallengesResponse>;
    ballot(challenge: Challenge): Promise<{ snapshot: Snapshot; pool: VoteImagesResponse; limit: number } | null>;
    release?(snapshot: Snapshot): boolean;
}

export async function runSharedPass<Snapshot>(
    page: PassPage<Snapshot>,
    signal: AbortSignal,
    submit: (snapshot: Snapshot, ids: string[]) => Promise<SubmissionOutcome>,
    actions?: Pick<VotingPassApi, 'applyBoost' | 'applyBoostToEntry' | 'applyTurbo'> &
        Partial<
            Pick<
                VotingPassApi,
                | 'runTurboGame'
                | 'getMyMissions'
                | 'getMyCompletedChallenges'
                | 'getEligiblePhotos'
                | 'getEligiblePhotosWalk'
                | 'getImageData'
                | 'getCurrentMemberProfile'
                | 'searchTagAutocomplete'
                | 'submitToChallenge'
            >
        >,
    options?: Partial<Pick<VotingPassDeps, 'currency' | 'entryAges' | 'missions' | 'operations' | 'scenarios'>> & {
        challengeId?: string | number;
    },
): Promise<void | 'blocked' | 'unavailable'> {
    // The shell must install its platform before this function loads the pass and logger.
    const cancellation =
        require('../../../core/voting/cancellation') as typeof import('../../../core/voting/cancellation');
    const { runVotingPass } =
        require('../../../core/services/votingOrchestrator') as typeof import('../../../core/services/votingOrchestrator');
    cancellation.reset();
    const cancel = () => cancellation.setCancelled(true);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    let readFailed = false;
    let current: Awaited<ReturnType<PassPage<Snapshot>['ballot']>> = null;
    const releaseCurrent = () => {
        if (current) page.release?.(current.snapshot);
        current = null;
    };
    const deny = async (): Promise<never> => {
        cancel();
        throw new Error('Action unavailable');
    };
    const api: VotingPassApi = {
        getActiveChallenges: async () => page.challenges(),
        getVoteImages: async (challenge) => {
            try {
                releaseCurrent();
                current = await page.ballot(challenge);
            } catch {
                current = null;
            }
            if (!current) {
                readFailed = true;
                cancel();
                return null;
            }
            return current.pool;
        },
        submitVotes: async (pool, _token, target = 100, maxVotes) => {
            if (signal.aborted || cancellation.isCancelled() || !current || current.pool !== pool)
                return { outcome: 'blocked' };
            const ballot = current;
            current = null;
            const cap = maxVotes === undefined ? ballot.limit : Math.min(ballot.limit, maxVotes);
            if (!Number.isInteger(cap) || cap < 1) {
                cancel();
                return { outcome: 'blocked' };
            }
            const selected = selectBallot(pool.images, pool.voting.exposure.exposure_factor, target, cap);
            if (selected.votedImageIds.length === 0 || selected.unusableRatios > 0) {
                cancel();
                return { outcome: 'blocked' };
            }
            const outcome = await submit(ballot.snapshot, selected.votedImageIds);
            if (outcome !== 'confirmed') cancel();
            return { outcome };
        },
        applyBoost: actions?.applyBoost ?? deny,
        applyBoostToEntry: actions?.applyBoostToEntry ?? deny,
        applyTurbo: actions?.applyTurbo ?? deny,
        getEligiblePhotos: actions?.getEligiblePhotos ?? deny,
        getEligiblePhotosWalk: actions?.getEligiblePhotosWalk,
        getImageData: actions?.getImageData ?? deny,
        getCurrentMemberProfile: actions?.getCurrentMemberProfile,
        searchTagAutocomplete: actions?.searchTagAutocomplete,
        submitToChallenge: actions?.submitToChallenge ?? deny,
        runTurboGame: actions?.runTurboGame ?? deny,
        getMyMissions: actions?.getMyMissions,
        getMyCompletedChallenges: actions?.getMyCompletedChallenges,
    };
    try {
        const { challengeId = null, ...deps } = options ?? {};
        const result = await runVotingPass('', challengeId, {
            ...deps,
            api,
            cleanupStaleMetadata: null,
            interChallengeDelay: () => 0,
        });
        if (readFailed) return 'unavailable';
        if (result.submissionOutcome === 'blocked') return 'blocked';
        if (!result.success && !signal.aborted && result.submissionOutcome !== 'uncertain') return 'unavailable';
    } finally {
        releaseCurrent();
        signal.removeEventListener('abort', cancel);
    }
}
