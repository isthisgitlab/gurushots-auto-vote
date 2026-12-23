import { pendingMarker as marker, reconcilePending } from './reconcile';
import { createMutationDispatcher, type MutationLease } from './dispatcher';
import type { VoteSubmissionOutcome } from '../../../core/types/votingPass';

export type RunStatus =
    | 'idle'
    | 'starting'
    | 'running'
    | 'stopping'
    | 'blocked'
    | 'uncertain'
    | 'unavailable'
    | 'disposed';
export type SubmissionOutcome = VoteSubmissionOutcome['outcome'];

export interface RunAdapter<Snapshot> {
    read(): Promise<{ accountId: string; snapshot: Snapshot } | null>;
    submit(snapshot: Snapshot, selectedIds: string[], signal: AbortSignal): Promise<SubmissionOutcome>;
    watchAccountChange(callback: () => void): () => void;
}

export interface RunDependencies<Snapshot> {
    adapter: RunAdapter<Snapshot>;
    locks: Pick<LockManager, 'request'>;
    pending: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
    lockScope?(accountId: string): Promise<string>;
    run(
        accountId: string,
        signal: AbortSignal,
        submit: (snapshot: Snapshot, ids: string[]) => Promise<SubmissionOutcome>,
        lease: MutationLease,
    ): Promise<void | 'blocked' | 'unavailable'>;
}

export function createRunController<Snapshot>(deps: RunDependencies<Snapshot>) {
    let status: RunStatus;
    try {
        status = deps.pending.getItem(marker) === null ? 'idle' : 'uncertain';
    } catch {
        status = 'unavailable';
    }
    let active: Promise<void> | null = null;
    let abort: AbortController | null = null;
    let disposed = false;
    let reconciling = false;
    const listeners = new Set<(status: RunStatus) => void>();
    const publish = (next: RunStatus) => {
        status = next;
        for (const listener of listeners) {
            try {
                listener(next);
            } catch {
                /* A presentation listener cannot stop the run guard. */
            }
        }
    };
    const stop = () => {
        if (abort && !abort.signal.aborted) {
            abort.abort();
            publish('stopping');
        }
    };
    const start = (): Promise<void> => {
        if (disposed || abort || reconciling) {
            if (abort) stop();
            return active ?? Promise.resolve();
        }
        const controller = new AbortController();
        abort = controller;
        publish('starting');
        const execute = async () => {
            let unwatch: (() => void) | undefined;
            let terminal: RunStatus | undefined;
            try {
                if (deps.pending.getItem(marker) !== null) {
                    publish('uncertain');
                    return;
                }
                const initial = await deps.adapter.read();
                if (controller.signal.aborted) return;
                if (!initial?.accountId) {
                    publish('unavailable');
                    return;
                }
                let accountChanged = false;
                const dispatcher = createMutationDispatcher({
                    locks: deps.locks,
                    pending: () => deps.pending,
                    accountScope: async (accountId) => (deps.lockScope ? deps.lockScope(accountId) : accountId),
                    readAccount: async () => {
                        if (controller.signal.aborted) return null;
                        const account = (await deps.adapter.read())?.accountId ?? null;
                        if (account !== initial.accountId) accountChanged = true;
                        return account;
                    },
                });
                const acquired = await dispatcher.withAccountOwnership(initial.accountId, async (lease) => {
                    if (controller.signal.aborted) return true;
                    if (deps.pending.getItem(marker) !== null) {
                        terminal = 'uncertain';
                        return true;
                    }
                    unwatch = deps.adapter.watchAccountChange(stop);
                    if (controller.signal.aborted) return true;
                    publish('running');
                    let submitting = false;
                    const submit = async (snapshot: Snapshot, ids: string[]): Promise<SubmissionOutcome> => {
                        if (controller.signal.aborted || submitting) return 'blocked';
                        submitting = true;
                        const outcome = await lease.dispatch({
                            source: 'scheduled',
                            action: 'vote',
                            target: { snapshot, ids },
                            irreversible: true,
                            validate: async () => !controller.signal.aborted,
                            execute: ({ snapshot: ballot, ids: selected }) =>
                                deps.adapter.submit(ballot, selected, controller.signal),
                        });
                        submitting = false;
                        if (outcome !== 'confirmed') {
                            const wasAborted = controller.signal.aborted;
                            stop();
                            if (outcome === 'unavailable') terminal = 'unavailable';
                            else if (outcome === 'uncertain') terminal = 'uncertain';
                            else if (!accountChanged && !wasAborted) terminal = 'blocked';
                        }
                        return outcome === 'unavailable' ? 'blocked' : outcome;
                    };
                    const result = await deps.run(initial.accountId, controller.signal, submit, lease);
                    if (result && !terminal) terminal = result;
                    return true;
                });
                if (acquired === null && !controller.signal.aborted) terminal = 'unavailable';
            } catch {
                if (!controller.signal.aborted) terminal = 'unavailable';
            } finally {
                try {
                    unwatch?.();
                } catch {
                    /* The lock must still be released. */
                }
                abort = null;
                if (disposed) publish('disposed');
                else if (terminal) publish(terminal);
                else if (status === 'starting' || status === 'running' || status === 'stopping') publish('idle');
            }
        };
        active = execute().finally(() => {
            active = null;
        });
        return active;
    };
    const reconcile = async (): Promise<boolean> => {
        if (disposed || active || reconciling || status !== 'uncertain') return false;
        reconciling = true;
        try {
            const cleared = await reconcilePending(deps, () => disposed);
            if (cleared && !disposed) publish('idle');
            return cleared;
        } catch {
            return false;
        } finally {
            reconciling = false;
        }
    };
    const dispose = async () => {
        disposed = true;
        stop();
        await active;
        publish('disposed');
        listeners.clear();
    };
    const subscribe = (listener: (status: RunStatus) => void) => {
        if (listeners.size >= 16) throw new Error('Too many listeners');
        listeners.add(listener);
        listener(status);
        return () => {
            listeners.delete(listener);
        };
    };
    return { start, stop, dispose, reconcile, subscribe, status: () => status };
}
