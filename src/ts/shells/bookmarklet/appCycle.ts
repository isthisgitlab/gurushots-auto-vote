import { preparePagePhotoAction } from './pagePhotoActions';
import { createPagePass } from './run/page';
import { runSharedPass } from './run/pass';
import { createPendingStorage } from './run/pending';
import { pendingMarker } from './run/reconcile';
import { guardAutomaticCurrency } from './bridge/currency';
import { createGuardedPageJoin } from './bridge/join';
import { dispatchPageSubmission } from './bridge/library';
import type { AppRuntimeContext } from './appRuntimeContext';
import type { createAppManualActions } from './appManualActions';

export function createAppCycle(context: AppRuntimeContext, actions: ReturnType<typeof createAppManualActions>) {
    const {
        win,
        doc,
        angular,
        account,
        accountScope,
        operation,
        isAccountReady,
        rememberRoster,
        recordLog,
        withLease,
        currencyStrategy,
        findChallenge,
        libraryDeps,
        rewards,
    } = context;
    const { dispatchBallot, turboOptions } = actions;
    const runCycle = async (mode?: string, challengeId?: string | number) => {
        if (mode !== undefined && mode !== 'full' && mode !== 'armed')
            return { success: false as const, error: 'Action unavailable' };
        if (operation.cycle || !isAccountReady()) return { success: false as const, error: 'Action unavailable' };
        const controller = new AbortController();
        operation.cycle = controller;
        try {
            const result = await withLease(async (currentLease) => {
                if (
                    controller.signal.aborted ||
                    createPendingStorage(win.localStorage, accountScope).getItem(pendingMarker) !== null
                )
                    return false;
                recordLog('cycle-started');
                let uncertain = false;
                const { runClaimPass } = await import('../../core/services/autoClaim');
                const readCompletedChallenges = (_token: string, start = 0, limit = 20) =>
                    rewards.readCompletedChallenges(start, limit);
                const claimReward = async (kind: 'challenge' | 'mission', target: string | number) => {
                    const execute = rewards.prepareClaim(kind, target);
                    if (!execute || controller.signal.aborted) return false;
                    const outcome = await currentLease.dispatch({
                        source: 'scheduled',
                        action: `claim-${kind}`,
                        target,
                        irreversible: true,
                        validate: async () => isAccountReady() && !controller.signal.aborted,
                        execute: async () => {
                            const result = await execute();
                            return result === 'refused' ? 'blocked' : result;
                        },
                    });
                    if (outcome !== 'uncertain') return outcome === 'confirmed';
                    uncertain = true;
                    controller.abort();
                    return 'uncertain' as const;
                };
                const cancellation = await import('../../core/voting/cancellation');
                cancellation.reset();
                const claims = {
                    accountReady: () => isAccountReady() && !controller.signal.aborted,
                    getMyCompletedChallenges: readCompletedChallenges,
                    getMyMissions: rewards.readMissions,
                    claimChallengeResources: (id: string | number) => claimReward('challenge', id),
                    claimMissionPrize: (id: string | number) => claimReward('mission', id),
                };
                const { createLifecycle } = await import('../../core/services/scenarioRunner/lifecycle');
                const { scenarioStateLedger } = await import('../../core/scenarioStateStore');
                const lifecycle = createLifecycle({
                    token: '',
                    ledger: scenarioStateLedger,
                    reads: { ...claims, getBankroll: currencyStrategy.getBankroll },
                    claims,
                    enabled: claims.accountReady,
                });
                if (challengeId !== undefined && !findChallenge(challengeId)) return false;
                await lifecycle.installation({ rules: challengeId === undefined });
                if (mode === 'armed') return !uncertain && claims.accountReady();
                const { loadMissionNeeds } = await import('../../core/services/missions');
                const missions = await loadMissionNeeds('', Date.now(), claims);
                if (challengeId === undefined) {
                    const { runJoinPass } = await import('../../core/services/joinChallenges');
                    const join = await createGuardedPageJoin(
                        doc,
                        angular,
                        account,
                        currentLease,
                        claims.accountReady,
                        () => {
                            uncertain = true;
                            cancellation.setCancelled(true);
                            controller.abort();
                        },
                        rememberRoster,
                    );
                    await runJoinPass('', Date.now(), { ...join, preJoin: lifecycle.preJoin }, missions);
                    await runClaimPass('', Date.now(), { ...claims, operations: lifecycle.operations });
                }
                if (controller.signal.aborted) return false;
                const applyPhoto = async (action: 'boost' | 'turbo', id: string | number, image: string) => {
                    const target = findChallenge(id);
                    const execute = target && preparePagePhotoAction(doc, angular, account, target, image, action);
                    if (!target || !execute || controller.signal.aborted) {
                        controller.abort();
                        throw new Error('Action unavailable');
                    }
                    const result = await currentLease.dispatch({
                        source: 'scheduled',
                        action,
                        target,
                        irreversible: true,
                        validate: async () =>
                            isAccountReady() && !controller.signal.aborted && findChallenge(id)?.row === target.row,
                        execute: async () => {
                            const outcome = await execute();
                            return outcome === 'refused' ? 'blocked' : outcome;
                        },
                    });
                    if (result !== 'confirmed') {
                        uncertain ||= result === 'uncertain';
                        controller.abort();
                        throw new Error('Action unavailable');
                    }
                    return { success: true };
                };
                const page = createPagePass(doc, angular, account, controller.signal);
                const { entryAgeLedger } = await import('../../core/entryAgeStore');
                const { autoSpendLedger } = await import('../../core/currencyAutoStore');
                const { swapBackLedger } = await import('../../core/swapBackStore');
                const readChallenges = page.challenges;
                page.challenges = async () => {
                    const current = await readChallenges();
                    if (current.fetchFailed) return current;
                    if (
                        !(await rememberRoster(
                            'active',
                            current.challenges.map(({ id }) => id),
                        )) ||
                        controller.signal.aborted
                    )
                        return { challenges: [], fetchFailed: true };
                    return current;
                };
                const outcome = await runSharedPass(
                    page,
                    controller.signal,
                    async (ballot, ids) => {
                        const dispatched = await dispatchBallot(currentLease, ballot, ids, controller.signal);
                        if (dispatched === 'uncertain') uncertain = true;
                        return dispatched === 'unavailable' ? 'blocked' : dispatched;
                    },
                    {
                        getEligiblePhotos: currencyStrategy.getEligiblePhotos,
                        getEligiblePhotosWalk: currencyStrategy.getEligiblePhotosWalk,
                        getImageData: currencyStrategy.getImageData,
                        getCurrentMemberProfile: currencyStrategy.getCurrentMemberProfile,
                        searchTagAutocomplete: currencyStrategy.searchTagAutocomplete,
                        submitToChallenge: (id, ids) =>
                            dispatchPageSubmission(libraryDeps, currentLease, id, ids, {
                                cancelled: () => controller.signal.aborted,
                                onUnclear: () => {
                                    uncertain = true;
                                    controller.abort();
                                },
                            }),
                        applyBoost: async (challenge, token) => {
                            const { applyBoost } =
                                require('../../core/strategies/real/applyBoost') as typeof import('../../core/strategies/real/applyBoost');
                            return applyBoost(challenge, token, (id, image) => applyPhoto('boost', id, image));
                        },
                        applyBoostToEntry: async (id, image) => {
                            if (id == null || !image) {
                                controller.abort();
                                throw new Error('Action unavailable');
                            }
                            return applyPhoto('boost', id, image);
                        },
                        applyTurbo: async (id, image) => ({ ok: true, raw: await applyPhoto('turbo', id, image) }),
                        getMyMissions: rewards.readMissions,
                        getMyCompletedChallenges: readCompletedChallenges,
                        runTurboGame: async (challenge, _token, options) => {
                            const target = findChallenge(challenge.id);
                            const transport =
                                target &&
                                turboOptions(
                                    target,
                                    currentLease,
                                    () => controller.signal.aborted || options?.isCancelled?.() === true,
                                );
                            if (!target || !transport) throw new Error('Action unavailable');
                            const { runTurboGame } =
                                require('../../core/strategies/real') as typeof import('../../core/strategies/real');
                            try {
                                return await runTurboGame(target, '', transport);
                            } finally {
                                if (
                                    createPendingStorage(win.localStorage, accountScope).getItem(pendingMarker) !== null
                                ) {
                                    uncertain = true;
                                    controller.abort();
                                }
                            }
                        },
                    },
                    {
                        challengeId,
                        operations: lifecycle.operations,
                        entryAges: entryAgeLedger,
                        missions,
                        scenarios: { ledger: scenarioStateLedger, enabled: claims.accountReady },
                        currency: {
                            strategy: {
                                ...guardAutomaticCurrency(currencyStrategy, currentLease, controller.signal, () => {
                                    uncertain = true;
                                    controller.abort();
                                }),
                                getVoteImages: async (challenge) => {
                                    const ballot = await page.ballot(challenge);
                                    return ballot && page.release?.(ballot.snapshot) ? ballot.pool : null;
                                },
                            },
                            swapLedger: swapBackLedger,
                            spendLedger: autoSpendLedger,
                        },
                    },
                );
                if (outcome || uncertain || !claims.accountReady()) return false;
                if (challengeId === undefined) await lifecycle.postClose();
                return !uncertain && claims.accountReady();
            });
            return result ? { success: true as const } : { success: false as const, error: 'Action unavailable' };
        } finally {
            operation.cycle = null;
        }
    };
    return runCycle;
}
