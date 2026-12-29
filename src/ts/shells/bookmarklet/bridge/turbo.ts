import { preparePageClassicTurbo } from '../pageClassicTurbo';
import { preparePageSnapTurbo } from '../pageSnapTurbo';
import type { TurboGameOptions } from '../../../core/strategies/real/snapGame';
import type { PageChallenge, SiteAngular } from '../pageAdapter';
import type { MutationLease } from '../run/dispatcher';

export function prepareBookmarkletTurboGame({
    doc,
    angular,
    account,
    target,
    lease,
    isCancelled,
    snapAvailable,
}: {
    doc: Document;
    angular: SiteAngular;
    account: string;
    target: PageChallenge;
    lease: MutationLease;
    isCancelled: () => boolean;
    snapAvailable: boolean;
}): TurboGameOptions | null {
    const guarded = async <T>(action: string, run: () => Promise<T>, uncertain?: (value: T) => boolean): Promise<T> => {
        const answer: { value?: T } = {};
        const outcome = await lease.dispatch({
            source: 'scheduled',
            action,
            target,
            irreversible: true,
            validate: async () => !isCancelled(),
            execute: async () => {
                const value = await run();
                answer.value = value;
                return uncertain?.(value) ? 'uncertain' : 'confirmed';
            },
        });
        if (outcome === 'uncertain' && answer.value !== undefined && uncertain?.(answer.value)) return answer.value;
        if (outcome !== 'confirmed' || answer.value === undefined) throw new Error('Action unavailable');
        return answer.value;
    };

    if (target.member?.turbo?.mode === 'classic') {
        const classic = preparePageClassicTurbo(doc, angular, account, target);
        if (!classic) return null;
        return {
            classicTransport: {
                getChallengeTurbo: async (...args) => {
                    if (isCancelled()) throw new Error('Action unavailable');
                    return classic.getChallengeTurbo(...args);
                },
                submitTurboSelection: (...args) =>
                    guarded('classic-turbo', () => classic.submitTurboSelection(...args)),
            },
        };
    }
    if (target.member?.turbo?.mode !== 'snap' || !snapAvailable) return null;
    const snap = preparePageSnapTurbo(doc, angular, account, target);
    if (!snap) return null;
    return {
        isCancelled,
        transport: {
            startTurboSession: (...args) => guarded('start-snap', () => snap.startTurboSession(...args)),
            submitSnapVote: (...args) =>
                guarded(
                    'snap-vote',
                    () => snap.submitSnapVote(...args),
                    (vote) => vote.unclear,
                ),
            submitSnapScore: (...args) =>
                guarded(
                    'snap-score',
                    () => snap.submitSnapScore(...args),
                    (score) => score.unclear,
                ),
            submitSnapRound: (...args) =>
                guarded(
                    'snap-round',
                    () => snap.submitSnapRound(...args),
                    (answer) => answer.unclear,
                ),
        },
    };
}
