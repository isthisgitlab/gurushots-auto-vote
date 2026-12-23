import { createPendingStorage } from '../../src/ts/shells/bookmarklet/run/pending';
import {
    createMutationDispatcher,
    type MutationLease,
    type MutationOutcome,
} from '../../src/ts/shells/bookmarklet/run/dispatcher';

function setup() {
    const values = new Map<string, string>();
    const storage: Storage = {
        get length() {
            return values.size;
        },
        clear: () => values.clear(),
        key: (index) => [...values.keys()][index] ?? null,
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => {
            values.set(key, value);
        },
        removeItem: (key) => {
            values.delete(key);
        },
    };
    let held = false;
    const locks: Pick<LockManager, 'request'> = {
        request: (async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) => {
            if (held) return callback(null);
            held = true;
            try {
                return await callback({ name: 'lock', mode: 'exclusive' });
            } finally {
                held = false;
            }
        }) as LockManager['request'],
    };
    let account: string | null = 'account';
    const deps = {
        pending: (scope: string) => createPendingStorage(storage, scope),
        locks,
        accountScope: async () => 'opaque',
        readAccount: async () => account,
    };
    return {
        storage,
        deps,
        setAccount: (value: string | null) => {
            account = value;
        },
    };
}

const request = () => ({
    action: 'fill',
    source: 'manual' as const,
    target: 'target',
    irreversible: true,
    confirm: jest.fn(async () => true),
    validate: jest.fn(async () => true),
    execute: jest.fn(async (): Promise<MutationOutcome> => 'confirmed'),
});

test('confirms, validates, and persists before dispatch', async () => {
    const { deps, storage } = setup();
    const action = request();
    action.execute.mockImplementation(async () => {
        expect(storage.getItem('gurushots-bookmarklet:pending:opaque')).toBe('pending');
        return 'confirmed';
    });
    const result = await createMutationDispatcher(deps).withAccountOwnership('account', async (lease) => {
        expect(lease.ownsAccount('opaque')).toBe(true);
        expect(lease.ownsAccount('other')).toBe(false);
        return lease.dispatch(action);
    });
    expect(result).toBe('confirmed');
    expect(action.confirm).toHaveBeenCalledWith('account', 'fill', 'target');
    expect(action.validate).toHaveBeenCalledWith('account', 'target');
    expect(storage.length).toBe(0);
});

test('decline and account or target changes block the action', async () => {
    const { deps, setAccount } = setup();
    const dispatcher = createMutationDispatcher(deps);
    const declined = request();
    declined.confirm.mockResolvedValue(false);
    expect(await dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(declined))).toBe('blocked');
    const changed = request();
    changed.confirm.mockImplementation(async () => {
        setAccount('other');
        return true;
    });
    expect(await dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(changed))).toBe('blocked');
    setAccount('account');
    const invalid = request();
    invalid.validate.mockResolvedValue(false);
    expect(await dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(invalid))).toBe('blocked');
    expect(declined.execute).not.toHaveBeenCalled();
    expect(changed.execute).not.toHaveBeenCalled();
    expect(invalid.execute).not.toHaveBeenCalled();
});

test('a change to read-only mode during confirmation blocks dispatch and clears the marker', async () => {
    const { deps, storage } = setup();
    let enabled = false;
    const dispatcher = createMutationDispatcher({ ...deps, canMutate: () => enabled });
    const action = request();
    const dispatch = () => dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(action));
    await expect(dispatch()).resolves.toBe('blocked');
    expect(action.confirm).not.toHaveBeenCalled();
    enabled = true;
    action.confirm.mockImplementationOnce(async () => {
        enabled = false;
        return true;
    });
    await expect(dispatch()).resolves.toBe('blocked');
    expect(action.execute).not.toHaveBeenCalled();
    expect(storage.length).toBe(0);
    enabled = true;
    await expect(dispatch()).resolves.toBe('confirmed');
    expect(action.execute).toHaveBeenCalledTimes(1);
});

test('uncertain state survives a new dispatcher and blocks repeats', async () => {
    const { deps } = setup();
    const action = request();
    action.execute.mockRejectedValue(new Error('lost result'));
    expect(
        await createMutationDispatcher(deps).withAccountOwnership('account', (lease) => lease.dispatch(action)),
    ).toBe('uncertain');
    const repeat = request();
    expect(
        await createMutationDispatcher(deps).withAccountOwnership('account', (lease) => lease.dispatch(repeat)),
    ).toBe('uncertain');
    expect(repeat.execute).not.toHaveBeenCalled();
});

test('storage errors block dispatch', async () => {
    const { deps, storage } = setup();
    storage.setItem = () => {
        throw new Error('unavailable');
    };
    const action = request();
    expect(
        await createMutationDispatcher(deps).withAccountOwnership('account', (lease) => lease.dispatch(action)),
    ).toBe('unavailable');
    expect(action.execute).not.toHaveBeenCalled();
});

test('a silently dropped marker write blocks dispatch', async () => {
    const { deps, storage } = setup();
    storage.setItem = () => {};
    const action = request();
    const dispatcher = createMutationDispatcher(deps);
    await expect(dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(action))).resolves.toBe(
        'unavailable',
    );
    expect(action.execute).not.toHaveBeenCalled();
});

test('a missing account scope never grants ownership', async () => {
    const { deps } = setup();
    const run = jest.fn(async () => true);
    const dispatcher = createMutationDispatcher({ ...deps, accountScope: async () => '' });
    await expect(dispatcher.withAccountOwnership('account', run)).resolves.toBeNull();
    expect(run).not.toHaveBeenCalled();
});

test('a reversible request rejected during validation leaves storage untouched', async () => {
    const { deps, storage } = setup();
    const action = { ...request(), irreversible: false };
    action.validate.mockResolvedValue(false);
    const dispatcher = createMutationDispatcher(deps);
    await expect(dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(action))).resolves.toBe(
        'blocked',
    );
    expect(action.execute).not.toHaveBeenCalled();
    expect(storage.length).toBe(0);
});

test('a validation error retains an armed marker', async () => {
    const { deps, storage } = setup();
    const action = request();
    action.validate.mockRejectedValue(new Error('site unavailable'));
    const dispatcher = createMutationDispatcher(deps);
    await expect(dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(action))).resolves.toBe(
        'uncertain',
    );
    expect(action.execute).not.toHaveBeenCalled();
    expect(storage.length).toBe(1);
});

test.each([true, false])('a marker that cannot be removed stays uncertain (valid target: %s)', async (valid) => {
    const { deps, storage } = setup();
    storage.removeItem = () => {};
    const action = request();
    action.validate.mockResolvedValue(valid);
    const onOutcome = jest.fn(() => {
        throw new Error('logs unavailable');
    });
    const dispatcher = createMutationDispatcher({ ...deps, onOutcome });
    await expect(dispatcher.withAccountOwnership('account', (lease) => lease.dispatch(action))).resolves.toBe(
        'uncertain',
    );
    expect(action.execute).toHaveBeenCalledTimes(valid ? 1 : 0);
    expect(onOutcome).toHaveBeenCalledWith('uncertain');
    expect(storage.length).toBe(1);
});

test('one tab owns the account and the lease expires', async () => {
    const { deps } = setup();
    const first = createMutationDispatcher(deps);
    const second = createMutationDispatcher(deps);
    let saved: MutationLease | undefined;
    await first.withAccountOwnership('account', async (lease) => {
        saved = lease;
        expect(await second.withAccountOwnership('account', async () => true)).toBeNull();
    });
    expect(saved?.ownsAccount('opaque')).toBe(false);
    expect(await saved?.dispatch(request())).toBe('blocked');
    expect(await second.withAccountOwnership('account', async () => true)).toBe(true);
});

test('reports unavailable when reading the pending marker throws', async () => {
    const { deps } = setup();
    deps.pending = () => ({
        getItem: () => {
            throw new Error('unavailable');
        },
        setItem: () => {},
        removeItem: () => {},
    });
    const action = request();
    expect(
        await createMutationDispatcher(deps).withAccountOwnership('account', (lease) => lease.dispatch(action)),
    ).toBe('unavailable');
    expect(action.execute).not.toHaveBeenCalled();
});
