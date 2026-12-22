import { pendingMarker, reconcilePending } from '../../src/ts/shells/bookmarklet/run/reconcile';

const lock = (granted: boolean): Pick<LockManager, 'request'> => ({
    request: (async (_name: string, _options: LockOptions, callback: LockGrantedCallback<boolean>) =>
        callback(granted ? { name: 'fixture', mode: 'exclusive' } : null)) as LockManager['request'],
});

test.each(['missing', 'changed', 'lock unavailable', 'disposed'] as const)(
    'does not clear a marker when %s',
    async (scenario) => {
        const removeItem = jest.fn();
        let reads = 0;
        const deps = {
            adapter: {
                read: async () => {
                    reads++;
                    if (scenario === 'missing') return null;
                    return { accountId: scenario === 'changed' && reads > 1 ? 'other' : 'fixture' };
                },
            },
            locks: lock(scenario !== 'lock unavailable'),
            pending: { removeItem, getItem: () => null },
        };
        expect(await reconcilePending(deps, () => scenario === 'disposed')).toBe(false);
        expect(removeItem).not.toHaveBeenCalled();
    },
);

test('clears only after rechecking account under the named lock', async () => {
    const removeItem = jest.fn();
    const locks = lock(true);
    const request = jest.spyOn(locks, 'request');
    const deps = {
        adapter: { read: async () => ({ accountId: 'fixture' }) },
        locks,
        pending: { removeItem, getItem: () => null },
        lockScope: async () => 'opaque',
    };
    expect(await reconcilePending(deps, () => false)).toBe(true);
    expect(request).toHaveBeenCalledWith('gurushots-bookmarklet:opaque', { ifAvailable: true }, expect.any(Function));
    expect(removeItem).toHaveBeenCalledWith(pendingMarker);
});
