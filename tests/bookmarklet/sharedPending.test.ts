/** @jest-environment @happy-dom/jest-environment */
import { createPendingStorage, readPendingState } from '../../src/ts/shells/bookmarklet/run/pending';
import { createRunController, type RunAdapter } from '../../src/ts/shells/bookmarklet/run/controller';

test('another tab cannot reconcile while a submission holds the account lock', async () => {
    localStorage.clear();
    let held = false;
    const locks = {
        request: (async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) => {
            if (held) return callback(null);
            held = true;
            try {
                return await callback({ name: 'fixture', mode: 'exclusive' });
            } finally {
                held = false;
            }
        }) as LockManager['request'],
    };
    let settle: (outcome: 'uncertain') => void = () => {};
    let started: () => void = () => {};
    const dispatched = new Promise<void>((resolve) => {
        started = resolve;
    });
    const adapter: RunAdapter<string> = {
        read: async () => ({ accountId: 'private-account', snapshot: 'fixture' }),
        submit: async () =>
            new Promise((resolve) => {
                settle = resolve;
                started();
            }),
        watchAccountChange: () => () => {},
    };
    const deps = {
        locks,
        pending: createPendingStorage(localStorage, 'opaque-scope'),
        adapter,
        run: async (
            _account: string,
            _signal: AbortSignal,
            submit: (snapshot: string, ids: string[]) => Promise<'confirmed' | 'blocked' | 'uncertain'>,
        ) => {
            await submit('fixture', ['photo']);
        },
    };
    const first = createRunController(deps);
    const running = first.start();
    await dispatched;
    const second = createRunController(deps);
    expect(second.status()).toBe('uncertain');
    expect(readPendingState(localStorage)).toBe('pending');
    expect(await second.reconcile()).toBe(false);
    expect(readPendingState(localStorage)).toBe('pending');
    settle('uncertain');
    await running;
    expect(await second.reconcile()).toBe(true);
    expect(readPendingState(localStorage)).toBe('clear');
    expect(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).join()).not.toContain(
        'private-account',
    );
});

test('a failed storage read blocks the fallback handoff', () => {
    const storage: Storage = {
        get length(): number {
            throw new Error('unavailable');
        },
        clear: () => {},
        getItem: () => null,
        key: () => null,
        removeItem: () => {},
        setItem: () => {},
    };
    expect(readPendingState(storage)).toBe('unavailable');
});

test('pending state is shared by scope and isolated from other scopes', () => {
    localStorage.clear();
    const first = createPendingStorage(localStorage, 'scope-a');
    const same = createPendingStorage(localStorage, 'scope-a');
    const other = createPendingStorage(localStorage, 'scope-b');
    expect(readPendingState(localStorage)).toBe('clear');
    first.setItem('ignored', 'pending');
    expect(same.getItem('another')).toBe('pending');
    expect(other.getItem('ignored')).toBeNull();
    expect(readPendingState(localStorage)).toBe('pending');
    same.removeItem('ignored');
    expect(readPendingState(localStorage)).toBe('clear');
});

test('an oversized storage listing is unavailable', () => {
    const storage: Storage = {
        length: 2049,
        clear: () => {},
        getItem: () => null,
        key: () => null,
        removeItem: () => {},
        setItem: () => {},
    };
    expect(readPendingState(storage)).toBe('unavailable');
});

test('ignores a missing key while enumerating storage', () => {
    const storage: Storage = {
        length: 1,
        clear: () => {},
        getItem: () => null,
        key: () => null,
        removeItem: () => {},
        setItem: () => {},
    };
    expect(readPendingState(storage)).toBe('clear');
});
