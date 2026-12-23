import {
    closeUnselectedPageBallot,
    enterPageBallot,
    listPageChallenges,
    openPageChallenge,
    pageVerificationOrObstruction,
    readPageAccount,
    readPageBallot,
} from '../pageAdapter';
import type { PageBallot, PageChallenge, SiteAngular } from '../pageAdapter';
import type { PassPage } from './pass';

export function createPagePass(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    signal: AbortSignal,
): PassPage<PageBallot> {
    let challenges: PageChallenge[] = [];
    return {
        release: (snapshot) => closeUnselectedPageBallot(doc, angular, snapshot),
        challenges: async () => {
            if (signal.aborted || readPageAccount(doc, angular) !== accountId)
                return { challenges: [], fetchFailed: true };
            const result = listPageChallenges(doc, angular, accountId);
            if (!result) return { challenges: [], fetchFailed: true };
            challenges = result;
            return { challenges: result };
        },
        ballot: async (challenge) => {
            const match = challenges.find((entry) => entry.id === String(challenge.id));
            if (
                signal.aborted ||
                !match ||
                doc.querySelector('modal-vote') ||
                !openPageChallenge(doc, angular, accountId, match)
            )
                return null;
            let entered = false;
            for (let attempt = 0; attempt < 100; attempt++) {
                if (signal.aborted || readPageAccount(doc, angular) !== accountId) return null;
                const ballot = readPageBallot(doc, angular, accountId);
                if (ballot) {
                    if (ballot.challengeId !== match.id || pageVerificationOrObstruction(doc, ballot.modal))
                        return null;
                    return {
                        snapshot: ballot,
                        pool: {
                            challenge: { id: match.id, title: match.title },
                            voting: { exposure: { exposure_factor: ballot.exposure } },
                            images: ballot.images,
                        },
                        limit: ballot.voteLimit,
                    };
                }
                if (!entered) entered = enterPageBallot(doc, angular, accountId, match.id);
                await new Promise<void>((resolve) => {
                    setTimeout(resolve, 50);
                });
            }
            return null;
        },
    };
}
