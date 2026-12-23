import { pendingMarker } from './reconcile';

export type MutationOutcome = 'confirmed' | 'blocked' | 'uncertain';
export type DispatchOutcome = MutationOutcome | 'unavailable';

export type MutationRequest<Target> = {
    action: string;
    target: Target;
    validate: (accountId: string, target: Target) => Promise<boolean>;
    irreversible: boolean;
    execute: (target: Target) => Promise<MutationOutcome>;
} & (
    | { source: 'manual'; confirm: (accountId: string, action: string, target: Target) => Promise<boolean> }
    | { source: 'scheduled' }
);

export interface MutationLease {
    ownsAccount(scope: string): boolean;
    dispatch<Target>(request: MutationRequest<Target>): Promise<DispatchOutcome>;
}

export interface DispatcherDependencies {
    locks: Pick<LockManager, 'request'>;
    pending(scope: string): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    accountScope(accountId: string): Promise<string>;
    readAccount(): Promise<string | null>;
    canMutate?(): boolean;
    onOutcome?(outcome: DispatchOutcome): void;
}

export function createMutationDispatcher(deps: DispatcherDependencies) {
    async function withAccountOwnership<T>(
        accountId: string,
        run: (lease: MutationLease) => Promise<T>,
    ): Promise<T | null> {
        try {
            if (!accountId || (await deps.readAccount()) !== accountId) return null;
            const scope = await deps.accountScope(accountId);
            if (!scope) return null;
            return await deps.locks.request(`gurushots-bookmarklet:${scope}`, { ifAvailable: true }, async (lock) => {
                if (!lock || (await deps.readAccount()) !== accountId) return null;
                const pending = deps.pending(scope);
                let active = true;
                let accepting = true;
                const inFlight = new Set<Promise<DispatchOutcome>>();
                const lease: MutationLease = {
                    ownsAccount: (candidate) => active && candidate === scope,
                    dispatch: <Target>(request: MutationRequest<Target>): Promise<DispatchOutcome> => {
                        if (!accepting || inFlight.size) return Promise.resolve('blocked');
                        const execute = async (): Promise<DispatchOutcome> => {
                            let marked = false;
                            try {
                                if (deps.canMutate?.() === false) return 'blocked';
                                if (pending.getItem(pendingMarker) !== null) return 'uncertain';
                                if (
                                    request.source === 'manual' &&
                                    !(await request.confirm(accountId, request.action, request.target))
                                )
                                    return 'blocked';
                                if (request.irreversible) {
                                    try {
                                        pending.setItem(pendingMarker, 'pending');
                                        if (pending.getItem(pendingMarker) !== 'pending') return 'unavailable';
                                        marked = true;
                                    } catch {
                                        return 'unavailable';
                                    }
                                }
                                if (
                                    (await deps.readAccount()) !== accountId ||
                                    !(await request.validate(accountId, request.target)) ||
                                    (await deps.readAccount()) !== accountId ||
                                    deps.canMutate?.() === false
                                ) {
                                    if (marked) {
                                        pending.removeItem(pendingMarker);
                                        if (pending.getItem(pendingMarker) !== null) return 'uncertain';
                                    }
                                    return 'blocked';
                                }
                                let outcome: MutationOutcome;
                                try {
                                    outcome = await request.execute(request.target);
                                } catch {
                                    outcome = 'uncertain';
                                }
                                if (marked && outcome !== 'uncertain') {
                                    pending.removeItem(pendingMarker);
                                    if (pending.getItem(pendingMarker) !== null) return 'uncertain';
                                }
                                return outcome;
                            } catch {
                                return marked ? 'uncertain' : 'unavailable';
                            }
                        };
                        const result = execute().then((outcome) => {
                            try {
                                deps.onOutcome?.(outcome);
                            } catch {
                                // A diagnostic write cannot change the observed action outcome.
                            }
                            inFlight.delete(result);
                            return outcome;
                        });
                        inFlight.add(result);
                        return result;
                    },
                };
                try {
                    return await run(lease);
                } finally {
                    accepting = false;
                    try {
                        await Promise.all(inFlight);
                    } finally {
                        active = false;
                    }
                }
            });
        } catch {
            return null;
        }
    }
    return { withAccountOwnership };
}
