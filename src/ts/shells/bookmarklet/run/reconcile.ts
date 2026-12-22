export const pendingMarker = 'gurushots-bookmarklet-pending';

type ReconcileDeps = {
    adapter: { read(): Promise<{ accountId: string } | null> };
    locks: Pick<LockManager, 'request'>;
    pending: Pick<Storage, 'getItem' | 'removeItem'>;
    lockScope?(accountId: string): Promise<string>;
};

export async function reconcilePending(deps: ReconcileDeps, disposed: () => boolean): Promise<boolean> {
    const initial = await deps.adapter.read();
    if (!initial?.accountId || disposed()) return false;
    const lockScope = deps.lockScope ? await deps.lockScope(initial.accountId) : initial.accountId;
    return deps.locks.request(`gurushots-bookmarklet:${lockScope}`, { ifAvailable: true }, async (lock) => {
        if (!lock || disposed()) return false;
        const current = await deps.adapter.read();
        if (disposed() || !current || current.accountId !== initial.accountId) return false;
        deps.pending.removeItem(pendingMarker);
        return deps.pending.getItem(pendingMarker) === null;
    });
}
