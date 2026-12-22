const prefix = 'gurushots-bookmarklet:pending:';

export function readPendingState(local: Storage): 'clear' | 'pending' | 'unavailable' {
    try {
        if (local.length > 2048) return 'unavailable';
        for (let index = 0; index < local.length; index++) {
            const key = local.key(index);
            if (key?.startsWith(prefix)) return 'pending';
        }
        return 'clear';
    } catch {
        return 'unavailable';
    }
}

export function createPendingStorage(
    local: Storage,
    accountScope: string,
): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
    const shared = `${prefix}${accountScope}`;
    return {
        getItem: () => local.getItem(shared),
        setItem: (_key, value) => {
            local.setItem(shared, value);
        },
        removeItem: () => {
            local.removeItem(shared);
        },
    };
}
