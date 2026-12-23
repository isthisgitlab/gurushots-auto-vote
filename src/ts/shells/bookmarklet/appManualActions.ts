import { selectBallot } from '../../core/voting/ballotSelector';
import { pageVerificationOrObstruction, submitPageBallot } from './pageAdapter';
import { readPageActiveChallenges } from './pageDiscovery';
import { preparePagePhotoAction } from './pagePhotoActions';
import { prepareBookmarkletTurboGame } from './bridge/turbo';
import { createPagePass } from './run/page';
import type { PageBallot, PageChallenge } from './pageAdapter';
import type { PassPage } from './run/pass';
import type { MutationLease } from './run/dispatcher';
import type { AppRuntimeContext } from './appRuntimeContext';

export function createAppManualActions(context: AppRuntimeContext) {
    const { win, doc, angular, account, operation, isAccountReady, withLease, findChallenge, model } = context;
    const photoAction = async (action: 'boost' | 'turbo', challengeId: string | number, imageId: string) => {
        const result = await withLease(async (lease) => {
            const target = findChallenge(challengeId);
            if (!target || typeof imageId !== 'string' || !imageId) return 'blocked';
            const execute = preparePagePhotoAction(doc, angular, account, target, imageId, action);
            if (!execute) return 'blocked';
            return lease.dispatch({
                source: 'manual',
                action,
                target,
                irreversible: true,
                confirm: async () =>
                    win.confirm(
                        `${action === 'boost' ? 'Boost' : 'Apply Turbo'}: ${target.title} / ${imageId}\nApstiprināt darbību? / Confirm this action?`,
                    ),
                validate: async () => isAccountReady() && findChallenge(challengeId)?.row === target.row,
                execute: async () => {
                    const outcome = await execute();
                    return outcome === 'refused' ? 'blocked' : outcome;
                },
            });
        });
        return result === 'confirmed'
            ? { success: true as const }
            : {
                  success: false as const,
                  error: result === 'uncertain' ? 'Action outcome uncertain' : 'Action unavailable',
              };
    };
    const turboOptions = (target: PageChallenge, currentLease: MutationLease, stopped: () => boolean) =>
        prepareBookmarkletTurboGame({
            doc,
            angular,
            account,
            target,
            lease: currentLease,
            snapAvailable: Boolean(model),
            isCancelled: () => stopped() || findChallenge(target.id)?.row !== target.row,
        });
    const playTurbo = async (challengeId: string | number) => {
        const result = await withLease(async (lease) => {
            const target = findChallenge(challengeId);
            if (!target) return false;
            const options = turboOptions(target, lease, () => !isAccountReady());
            if (!options || !win.confirm(`Earn Turbo: ${target.title}\nApstiprināt darbību? / Confirm this action?`))
                return false;
            if (findChallenge(challengeId)?.row !== target.row) return false;
            const { runTurboGame } =
                require('../../core/strategies/real') as typeof import('../../core/strategies/real');
            const classic = target.member?.turbo?.mode === 'classic';
            const game = await runTurboGame(target, '', options).catch((error: unknown) => {
                if (!classic) throw error;
                return null;
            });
            if (game?.won) return true;
            if (!classic || findChallenge(challengeId)?.row !== target.row) return false;
            // Classic can refuse to start when the site row still says FREE after a win.
            const current = await readPageActiveChallenges(doc, angular, account);
            return (
                isAccountReady() &&
                findChallenge(challengeId)?.row === target.row &&
                current?.some(
                    (challenge) => String(challenge.id) === target.id && challenge.member?.turbo?.state === 'WON',
                ) === true
            );
        });
        return result ? { success: true as const } : { success: false as const, error: 'Action unavailable' };
    };
    const dispatchBallot = (current: MutationLease, ballot: PageBallot, ids: string[], signal: AbortSignal) =>
        current.dispatch({
            source: 'scheduled',
            action: 'vote',
            target: ballot,
            irreversible: true,
            validate: async () => isAccountReady() && !signal.aborted,
            execute: () =>
                submitPageBallot(
                    doc,
                    angular,
                    ballot,
                    ids,
                    () => pageVerificationOrObstruction(doc, ballot.modal),
                    signal,
                ),
        });
    const voteManually = async (challengeId?: string | number) => {
        const failure = { success: false as const, error: 'Action unavailable' };
        if (operation.cycle || !isAccountReady()) return failure;
        const controller = new AbortController();
        operation.cycle = controller;
        try {
            return (
                (await withLease(async (current) => {
                    const page = createPagePass(doc, angular, account, controller.signal);
                    const { challenges, fetchFailed } = await page.challenges();
                    const target = challenges.find(({ id }) => String(id) === String(challengeId));
                    if (fetchFailed || (challengeId !== undefined && !target)) return failure;
                    const subject = target ? target.title : 'GuruShots';
                    if (!win.confirm(`${subject}\nBalsot līdz 100%? / Vote up to 100%?`)) return failure;
                    const { submitVotesForChallenge, voteAllChallengesManual } =
                        await import('../../core/services/manualVote');
                    const settings = await import('../../core/settings');
                    let ballot: Awaited<ReturnType<PassPage<PageBallot>['ballot']>> = null;
                    const strategy: Parameters<typeof submitVotesForChallenge>[1] = {
                        getVoteImages: async (challenge) => {
                            if (controller.signal.aborted || settings.scenarioSubjectAvailable(challenge.id) === false)
                                return null;
                            ballot = await page.ballot(challenge);
                            return ballot?.pool ?? null;
                        },
                        submitVotes: async (pool, _token, target = 100) => {
                            if (!ballot || pool !== ballot.pool) throw new Error('Action unavailable');
                            const { snapshot, limit } = ballot;
                            const { votedImageIds, unusableRatios } = selectBallot(
                                pool.images,
                                snapshot.exposure,
                                target,
                                limit,
                            );
                            if (
                                unusableRatios ||
                                !votedImageIds.length ||
                                (await dispatchBallot(current, snapshot, votedImageIds, controller.signal)) !==
                                    'confirmed'
                            ) {
                                controller.abort();
                                throw new Error('Action unavailable');
                            }
                            return undefined;
                        },
                    };
                    if (target) {
                        const result = await submitVotesForChallenge(
                            target,
                            strategy,
                            '',
                            Math.floor(Date.now() / 1000),
                        );
                        return result.outcome === 'not-eligible' ? failure : { success: true as const };
                    }
                    const stats = await voteAllChallengesManual(challenges, strategy, '');
                    return controller.signal.aborted ? failure : { success: true as const, stats };
                })) ?? failure
            );
        } finally {
            operation.cycle = null;
        }
    };
    return { photoAction, playTurbo, dispatchBallot, turboOptions, voteManually };
}
