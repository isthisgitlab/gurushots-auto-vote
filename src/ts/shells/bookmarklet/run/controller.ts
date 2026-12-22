import { pendingMarker as marker, reconcilePending } from './reconcile';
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
            let submitting = false;
            let submission: Promise<SubmissionOutcome> | undefined;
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
                const lockScope = deps.lockScope ? await deps.lockScope(initial.accountId) : initial.accountId;
                if (controller.signal.aborted) return;
                await deps.locks.request(`gurushots-bookmarklet:${lockScope}`, { ifAvailable: true }, async (lock) => {
                    if (!lock) {
                        publish('unavailable');
                        return;
                    }
                    if (controller.signal.aborted) return;
                    if (deps.pending.getItem(marker) !== null) {
                        terminal = 'uncertain';
                        return;
                    }
                    unwatch = deps.adapter.watchAccountChange(stop);
                    const current = await deps.adapter.read();
                    if (controller.signal.aborted) return;
                    if (!current || current.accountId !== initial.accountId) {
                        publish('unavailable');
                        return;
                    }
                    publish('running');
                    const submit = async (snapshot: Snapshot, ids: string[]): Promise<SubmissionOutcome> => {
                        if (controller.signal.aborted || submitting) return 'blocked';
                        submitting = true;
                        try {
                            const latest = await deps.adapter.read();
                            if (controller.signal.aborted || !latest || latest.accountId !== initial.accountId) {
                                stop();
                                return 'blocked';
                            }
                            try {
                                if (deps.pending.getItem(marker) !== null) {
                                    stop();
                                    terminal = 'uncertain';
                                    return 'uncertain';
                                }
                                deps.pending.setItem(marker, 'pending');
                                if (deps.pending.getItem(marker) !== 'pending') throw new Error('marker');
                            } catch {
                                stop();
                                terminal = 'unavailable';
                                return 'blocked';
                            }
                            let outcome: SubmissionOutcome;
                            try {
                                outcome = await deps.adapter.submit(snapshot, ids, controller.signal);
                            } catch {
                                outcome = 'uncertain';
                            }
                            if (outcome !== 'uncertain') {
                                try {
                                    deps.pending.removeItem(marker);
                                    if (deps.pending.getItem(marker) !== null) outcome = 'uncertain';
                                } catch {
                                    outcome = 'uncertain';
                                }
                            }
                            if (outcome !== 'confirmed') {
                                stop();
                                terminal = outcome;
                            }
                            return outcome;
                        } finally {
                            submitting = false;
                        }
                    };
                    try {
                        const result = await deps.run(initial.accountId, controller.signal, (snapshot, ids) => {
                            if (submitting) return Promise.resolve('blocked');
                            const pendingSubmission = submit(snapshot, ids);
                            if (submitting) submission = pendingSubmission;
                            return pendingSubmission;
                        });
                        if (result && !terminal) terminal = result;
                    } finally {
                        if (submission) await submission;
                    }
                });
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
