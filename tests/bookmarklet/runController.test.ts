import {
    createRunController,
    type RunAdapter,
    type RunDependencies,
    type RunStatus,
} from '../../src/ts/shells/bookmarklet/run/controller';

const locks = {
    request: (async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
        callback({ name: 'fixture', mode: 'exclusive' })) as LockManager['request'],
};

function fixture(outcome: 'confirmed' | 'blocked' | 'uncertain' = 'confirmed') {
    const values = new Map<string, string>();
    const pending = {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
            values.set(key, value);
        },
        removeItem: (key: string) => {
            values.delete(key);
        },
    };
    const adapter: RunAdapter<string> = {
        read: async () => ({ accountId: 'fixture', snapshot: 'ballot' }),
        submit: jest.fn(async () => outcome),
        watchAccountChange: () => () => {},
    };
    const run: RunDependencies<string>['run'] = async (_account, _signal, submit) => {
        await submit('ballot', ['photo']);
    };
    return { pending, adapter, locks, run };
}

test('uncertain submissions require reconciliation, including after reload', async () => {
    const deps = fixture('uncertain');
    const statuses: RunStatus[] = [];
    const controller = createRunController(deps);
    controller.subscribe((status) => statuses.push(status));
    await controller.start();
    expect(statuses.at(-1)).toBe('uncertain');
    const reloaded = createRunController(deps);
    await reloaded.start();
    expect(deps.adapter.submit).toHaveBeenCalledTimes(1);
    expect(await reloaded.reconcile()).toBe(true);
    await reloaded.start();
    expect(deps.adapter.submit).toHaveBeenCalledTimes(2);
});

test('stop holds the run until the dispatched submission settles', async () => {
    const deps = fixture();
    let settle: (value: 'confirmed') => void = () => {};
    let started: () => void = () => {};
    const submissionStarted = new Promise<void>((resolve) => {
        started = resolve;
    });
    deps.adapter.submit = jest.fn(
        () =>
            new Promise((resolve) => {
                settle = resolve;
                started();
            }),
    );
    const controller = createRunController(deps);
    const statuses: RunStatus[] = [];
    controller.subscribe((status) => statuses.push(status));
    const run = controller.start();
    await submissionStarted;
    controller.stop();
    expect(statuses.at(-1)).toBe('stopping');
    settle('confirmed');
    await run;
    expect(statuses.at(-1)).toBe('idle');
});

test('a blocked submission stops the run and clears its marker', async () => {
    const deps = fixture('blocked');
    const controller = createRunController(deps);
    await controller.start();
    expect(controller.status()).toBe('blocked');
    expect(deps.pending.getItem('gurushots-bookmarklet-pending')).toBeNull();
    await controller.start();
    expect(deps.adapter.submit).toHaveBeenCalledTimes(2);
});

test('an unwritable pending marker prevents dispatch', async () => {
    const deps = fixture();
    deps.pending.setItem = () => {
        throw new Error('unavailable');
    };
    const controller = createRunController(deps);
    await controller.start();
    expect(controller.status()).toBe('unavailable');
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('uncertain status is published after the lock is released', async () => {
    const deps = fixture('uncertain');
    let callbackDone: () => void = () => {};
    let release: () => void = () => {};
    const done = new Promise<void>((resolve) => {
        callbackDone = resolve;
    });
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    deps.locks = {
        request: (async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) => {
            await callback({ name: 'fixture', mode: 'exclusive' });
            callbackDone();
            await gate;
        }) as LockManager['request'],
    };
    const controller = createRunController(deps);
    const run = controller.start();
    await done;
    expect(controller.status()).toBe('stopping');
    release();
    await run;
    expect(controller.status()).toBe('uncertain');
});

test('dispose stops a run and removes its account watcher', async () => {
    const deps = fixture();
    const unwatch = jest.fn();
    deps.adapter.watchAccountChange = () => unwatch;
    deps.run = async (_account, signal) => {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    };
    const controller = createRunController(deps);
    let started: () => void = () => {};
    const running = new Promise<void>((resolve) => {
        started = resolve;
    });
    controller.subscribe((status) => {
        if (status === 'running') started();
    });
    const run = controller.start();
    await running;
    await controller.dispose();
    await run;
    expect(unwatch).toHaveBeenCalledTimes(1);
    expect(controller.status()).toBe('disposed');
});

test.each(['missing account', 'changed account', 'lock unavailable', 'read error'] as const)(
    'refuses a run on %s',
    async (scenario) => {
        const deps = fixture();
        if (scenario === 'missing account') deps.adapter.read = async () => null;
        if (scenario === 'changed account') {
            let reads = 0;
            deps.adapter.read = async () => ({
                accountId: ++reads === 1 ? 'fixture' : 'different',
                snapshot: 'ballot',
            });
        }
        if (scenario === 'read error')
            deps.adapter.read = async () => {
                throw new Error('unavailable');
            };
        if (scenario === 'lock unavailable')
            deps.locks = {
                request: (async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
                    callback(null)) as LockManager['request'],
            };
        const controller = createRunController(deps);
        await controller.start();
        expect(controller.status()).toBe('unavailable');
        expect(deps.adapter.submit).not.toHaveBeenCalled();
    },
);

test.each(['submit throws', 'marker removal throws', 'marker remains after removal'] as const)(
    'requires reconciliation when %s',
    async (scenario) => {
        const deps = fixture();
        if (scenario === 'submit throws')
            deps.adapter.submit = jest.fn(async () => {
                throw new Error('unknown');
            });
        if (scenario === 'marker removal throws')
            deps.pending.removeItem = () => {
                throw new Error('unavailable');
            };
        if (scenario === 'marker remains after removal') deps.pending.removeItem = () => {};
        const controller = createRunController(deps);
        await controller.start();
        expect(controller.status()).toBe('uncertain');
        expect(deps.pending.getItem('gurushots-bookmarklet-pending')).toBe('pending');
    },
);

test('refuses dispatch when the account changes before submission', async () => {
    const deps = fixture();
    let reads = 0;
    deps.adapter.read = async () => ({ accountId: ++reads < 3 ? 'fixture' : 'different', snapshot: 'ballot' });
    const controller = createRunController(deps);
    await controller.start();
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('detects an unreadable marker on initial status and start', async () => {
    const deps = fixture();
    deps.pending.getItem = () => {
        throw new Error('unavailable');
    };
    const controller = createRunController(deps);
    expect(controller.status()).toBe('unavailable');
    await controller.start();
    expect(controller.status()).toBe('unavailable');
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('limits subscriptions and allows a listener to unsubscribe', () => {
    const controller = createRunController(fixture());
    const listener = jest.fn();
    const unsubscribe = controller.subscribe(listener);
    unsubscribe();
    expect(listener).toHaveBeenCalledWith('idle');
    for (let index = 0; index < 16; index++) controller.subscribe(() => {});
    expect(() => controller.subscribe(() => {})).toThrow('Too many listeners');
});

test('repeat start aborts an in-progress run', async () => {
    const deps = fixture();
    let started: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
        started = resolve;
    });
    deps.run = async (_account, signal) => {
        started();
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
    };
    const controller = createRunController(deps);
    const run = controller.start();
    await ready;
    await controller.start();
    await run;
    expect(controller.status()).toBe('idle');
});

test.each([3, 4])('a marker found on read %i fences the run', async (markedRead) => {
    const deps = fixture();
    const read = deps.pending.getItem;
    let count = 0;
    deps.pending.getItem = (key) => (++count === markedRead ? 'pending' : read(key));
    const controller = createRunController(deps);
    await controller.start();
    expect(controller.status()).toBe('uncertain');
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('a reconciliation read failure leaves the marker in place', async () => {
    const deps = fixture('uncertain');
    const controller = createRunController(deps);
    await controller.start();
    deps.adapter.read = async () => {
        throw new Error('unavailable');
    };
    expect(await controller.reconcile()).toBe(false);
    expect(controller.status()).toBe('uncertain');
    expect(deps.pending.getItem('gurushots-bookmarklet-pending')).toBe('pending');
});

test('aborts while waiting for the account read', async () => {
    const deps = fixture();
    let finish: (value: { accountId: string; snapshot: string }) => void = () => {};
    deps.adapter.read = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const controller = createRunController(deps);
    const run = controller.start();
    controller.stop();
    finish({ accountId: 'fixture', snapshot: 'ballot' });
    await run;
    expect(deps.adapter.submit).not.toHaveBeenCalled();
    expect(controller.status()).toBe('idle');
});

test('aborts while the lock scope is computed', async () => {
    const deps: RunDependencies<string> = fixture();
    let finish: (value: string) => void = () => {};
    let started: () => void = () => {};
    const computing = new Promise<void>((resolve) => {
        started = resolve;
    });
    deps.lockScope = () =>
        new Promise((resolve) => {
            finish = resolve;
            started();
        });
    const controller = createRunController(deps);
    const run = controller.start();
    await computing;
    controller.stop();
    finish('scope');
    await run;
    expect(controller.status()).toBe('idle');
});

test('aborts before a granted lock starts work', async () => {
    const deps = fixture();
    const controller = createRunController(deps);
    deps.locks = {
        request: (async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) => {
            controller.stop();
            await callback({ name: 'fixture', mode: 'exclusive' });
        }) as LockManager['request'],
    };
    await controller.start();
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('returns a run failure without dispatching', async () => {
    const deps: RunDependencies<string> = fixture();
    deps.run = async () => 'unavailable';
    const controller = createRunController(deps);
    await controller.start();
    expect(controller.status()).toBe('unavailable');
});

test('a throwing status listener does not stop the run', async () => {
    const controller = createRunController(fixture());
    controller.subscribe((status) => {
        if (status !== 'idle') throw new Error('listener');
    });
    await controller.start();
    expect(controller.status()).toBe('idle');
});

test('a marker that cannot be read back prevents dispatch', async () => {
    const deps = fixture();
    const read = deps.pending.getItem;
    let count = 0;
    deps.pending.getItem = (key) => (++count === 5 ? null : read(key));
    const controller = createRunController(deps);
    await controller.start();
    expect(controller.status()).toBe('unavailable');
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('concurrent submissions cannot dispatch twice', async () => {
    const deps: RunDependencies<string> = fixture();
    let settle: (value: 'confirmed') => void = () => {};
    let started: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
        started = resolve;
    });
    deps.adapter.submit = jest.fn(
        () =>
            new Promise((resolve) => {
                settle = resolve;
                started();
            }),
    );
    deps.run = async (_account, _signal, submit) => {
        const first = submit('ballot', ['photo']);
        expect(await submit('ballot', ['photo'])).toBe('blocked');
        await ready;
        settle('confirmed');
        await first;
    };
    const controller = createRunController(deps);
    await controller.start();
    expect(deps.adapter.submit).toHaveBeenCalledTimes(1);
});

test('a stop listener fences a runner that tries to submit anyway', async () => {
    const deps: RunDependencies<string> = fixture();
    const controller = createRunController(deps);
    controller.subscribe((status) => {
        if (status === 'running') controller.stop();
    });
    deps.run = async (_account, _signal, submit) => {
        expect(await submit('ballot', ['photo'])).toBe('blocked');
    };
    await controller.start();
    controller.stop();
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('a start during synchronous status delivery stops the pending start', async () => {
    const controller = createRunController(fixture());
    let nested: Promise<void> | null = null;
    controller.subscribe((status) => {
        if (status === 'starting') nested = controller.start();
    });
    await controller.start();
    await nested;
    expect(controller.status()).toBe('idle');
});

test('aborts while rechecking the account under the lock', async () => {
    const deps = fixture();
    let finish: (value: { accountId: string; snapshot: string }) => void = () => {};
    let started: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
        started = resolve;
    });
    let reads = 0;
    deps.adapter.read = () => {
        if (++reads === 1) return Promise.resolve({ accountId: 'fixture', snapshot: 'ballot' });
        return new Promise((resolve) => {
            finish = resolve;
            started();
        });
    };
    const controller = createRunController(deps);
    const run = controller.start();
    await waiting;
    controller.stop();
    finish({ accountId: 'fixture', snapshot: 'ballot' });
    await run;
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('an aborted runner rejection does not replace the stopped status with an error', async () => {
    const deps: RunDependencies<string> = fixture();
    let started: () => void = () => {};
    const waiting = new Promise<void>((resolve) => {
        started = resolve;
    });
    deps.run = async (_account, signal) => {
        started();
        await new Promise<void>((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }),
        );
    };
    const controller = createRunController(deps);
    const run = controller.start();
    await waiting;
    controller.stop();
    await run;
    expect(controller.status()).toBe('idle');
});

test('reconciliation is refused outside an uncertain idle state', async () => {
    const controller = createRunController(fixture());
    expect(await controller.reconcile()).toBe(false);
    await controller.dispose();
    expect(await controller.reconcile()).toBe(false);
    await controller.start();
    expect(controller.status()).toBe('disposed');
});

test('shares account ownership with the run and expires the lease after it returns', async () => {
    const deps: RunDependencies<string> = fixture();
    deps.lockScope = async () => 'opaque';
    let ownsAccount: (scope: string) => boolean = () => false;
    deps.run = async (_account, _signal, submit, lease) => {
        ownsAccount = lease.ownsAccount;
        expect(ownsAccount('opaque')).toBe(true);
        expect(ownsAccount('other')).toBe(false);
        expect(await submit('ballot', ['photo'])).toBe('confirmed');
    };
    await createRunController(deps).start();
    expect(ownsAccount('opaque')).toBe(false);
});

test('retains the lock and publishes uncertainty after an unawaited vote settles', async () => {
    const deps: RunDependencies<string> = fixture();
    let settle: (value: 'uncertain') => void = () => {};
    let started: () => void = () => {};
    let ownsAccount: (scope: string) => boolean = () => false;
    const ready = new Promise<void>((resolve) => {
        started = resolve;
    });
    deps.adapter.submit = jest.fn(
        () =>
            new Promise((resolve) => {
                settle = resolve;
                started();
            }),
    );
    deps.run = async (_account, _signal, submit, lease) => {
        ownsAccount = lease.ownsAccount;
        submit('ballot', ['photo']).catch(() => {});
    };
    const controller = createRunController(deps);
    const running = controller.start();
    await ready;
    expect(ownsAccount('fixture')).toBe(true);
    settle('uncertain');
    await running;
    expect(controller.status()).toBe('uncertain');
    expect(ownsAccount('fixture')).toBe(false);
    expect(deps.pending.getItem('gurushots-bookmarklet-pending')).toBe('pending');
});

test('refuses ownership when the account disappears during the ownership check', async () => {
    const deps = fixture();
    let reads = 0;
    deps.adapter.read = async () => (++reads === 1 ? { accountId: 'fixture', snapshot: 'ballot' } : null);
    const controller = createRunController(deps);
    await controller.start();
    expect(controller.status()).toBe('unavailable');
});

test('stops if cancellation arrives after the locked account read', async () => {
    const deps = fixture();
    let reads = 0;
    const controller = createRunController(deps);
    deps.adapter.read = async () => {
        if (++reads === 3) controller.stop();
        return { accountId: 'fixture', snapshot: 'ballot' };
    };
    await controller.start();
    expect(deps.adapter.submit).not.toHaveBeenCalled();
    expect(controller.status()).toBe('idle');
});

test('stops when the account watcher immediately detects a change', async () => {
    const deps = fixture();
    const unwatch = jest.fn();
    deps.adapter.watchAccountChange = (stop) => {
        stop();
        return unwatch;
    };
    const controller = createRunController(deps);
    await controller.start();
    expect(unwatch).toHaveBeenCalled();
    expect(deps.adapter.submit).not.toHaveBeenCalled();
});

test('does not publish blocked when a stopped submission returns blocked', async () => {
    const deps = fixture();
    let settle: (value: 'blocked') => void = () => {};
    let entered: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
        entered = resolve;
    });
    deps.adapter.submit = jest.fn(
        () =>
            new Promise((resolve) => {
                settle = resolve;
                entered();
            }),
    );
    const controller = createRunController(deps);
    const run = controller.start();
    await ready;
    controller.stop();
    settle('blocked');
    await run;
    expect(controller.status()).toBe('idle');
});

test('does not replace stopped status when the initial marker read throws', async () => {
    const deps = fixture();
    const controller = createRunController(deps);
    deps.pending.getItem = () => {
        throw new Error('unavailable');
    };
    controller.subscribe((status) => {
        if (status === 'starting') controller.stop();
    });
    await controller.start();
    expect(controller.status()).toBe('idle');
});
