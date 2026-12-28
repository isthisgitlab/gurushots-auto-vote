/**
 * The phone's peer bridge: the generated window.api settles on the host's
 * results, a lost connection answers a spend with "unclear — check before
 * retrying" and every other invoke with a failure, nothing is replayed after
 * a reconnect, the local channels act in the phone, and the hello handshake
 * tells a fellow phone from the desktop.
 */

import { installPeerBridge, installStandalonePeerBridge, LOCAL_CHANNELS } from '../../src/ts/shells/remote/bridge/peer';
import { HELLO_RETRY_MS, HOST_ANSWER_TIMEOUT_MS } from '../../src/ts/core/remote/helloRepeat';
import {
    APP_VERSION,
    LINK_VERSION,
    PROTOCOL_VERSION,
    REMOTE_RESULT_TOO_LARGE,
    REMOTE_RESULT_UNSENDABLE,
} from '../../src/ts/core/remote/protocol';
import { REMOTE_SAY_HELLO_FIRST } from '../../src/ts/core/remote/dispatch';
import { TransportStub } from '../helpers/remoteTransport';
import { readHostPresentation } from '../../src/ts/core/remote/hostPresentation';
import {
    remoteConnectionState,
    remoteHostPath,
    remoteHostPeerId,
    setRemoteConnectionState,
    setRemoteHostPath,
    setRemoteHostPeerId,
} from '../../src/ts/core/remote/connectionState';

// Keep this suite on the unavailable-storage path without reading Node's getter.
const localStorageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
beforeAll(() => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: undefined });
});
afterAll(() => {
    if (localStorageDescriptor) Object.defineProperty(globalThis, 'localStorage', localStorageDescriptor);
    else Reflect.deleteProperty(globalThis, 'localStorage');
});

const hostHello = {
    t: 'hello',
    version: APP_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    linkVersion: LINK_VERSION,
    host: true,
};
const fellowHello = {
    t: 'hello',
    version: APP_VERSION,
    protocolVersion: PROTOCOL_VERSION,
    linkVersion: LINK_VERSION,
    host: false,
};

// The bridge listens for the page lifecycle; the node test environment has no window, so a stub takes
// the listeners and the tests fire them.
type PageEvent = { persisted: boolean };
let pageListeners: Map<string, Array<(event: PageEvent) => void>>;
const firePage = (type: 'pagehide' | 'pageshow', persisted: boolean): void => {
    for (const handler of pageListeners.get(type) ?? []) handler({ persisted });
};
beforeEach(() => {
    pageListeners = new Map();
    Object.defineProperty(globalThis, 'addEventListener', {
        configurable: true,
        writable: true,
        value: (type: string, handler: (event: PageEvent) => void) => {
            pageListeners.set(type, [...(pageListeners.get(type) ?? []), handler]);
        },
    });
});
afterEach(() => {
    delete (globalThis as { addEventListener?: unknown }).addEventListener;
    setRemoteHostPath('direct');
});

const flushAsync = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
};

test('standalone bridge cancels an invoke without sending and releases the session', async () => {
    jest.useFakeTimers();
    const phone = new TransportStub('phone');
    jest.spyOn(phone, 'leave').mockRejectedValueOnce(new Error('close failed'));
    const dispose = installStandalonePeerBridge(phone, {
        confirm: async () => () => false,
        started: () => 1,
        settled: jest.fn(),
    });
    const api = (globalThis as { api?: Record<string, (...args: unknown[]) => unknown> }).api;
    if (!api) throw new Error('Bridge did not install');
    await expect(api.fillExposure('challenge')).rejects.toThrow();
    await expect(api.setGlobalDefault('boostTime', 10)).resolves.toBe(false);
    await expect(api.setSetting('boostTime', 10)).resolves.toBe(false);
    expect(phone.sent).toHaveLength(0);
    dispose();
    dispose();
    await flushAsync();
    expect(phone.leave).toHaveBeenCalledTimes(1);
    expect((globalThis as { api?: object }).api).toBeUndefined();
    jest.useRealTimers();
    setRemoteConnectionState('connecting');
    setRemoteHostPeerId(null);
});

test('a failed connection watcher registration removes earlier listeners', () => {
    jest.useFakeTimers();
    const phone = new TransportStub('phone');
    const unsubscribe = jest.fn();
    jest.spyOn(phone, 'onPeerJoin').mockReturnValue(unsubscribe);
    jest.spyOn(phone, 'onPeerLeave').mockImplementation(() => {
        throw new Error('registration failed');
    });
    expect(() =>
        installStandalonePeerBridge(phone, { confirm: async () => () => true, started: () => 1, settled: jest.fn() }),
    ).toThrow('registration failed');
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
});

test('a transport without path-change notifications connects and disposes', () => {
    jest.useFakeTimers();
    const phone = new TransportStub('phone');
    Object.defineProperty(phone, 'onPathChange', { value: undefined });
    const dispose = installStandalonePeerBridge(phone, {
        confirm: async () => () => true,
        started: () => 1,
        settled: jest.fn(),
    });
    phone.receiveFromPeer(hostHello, 'host');
    expect(remoteConnectionState()).toBe('connected');
    dispose();
    expect(phone.left).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
    setRemoteConnectionState('connecting');
    setRemoteHostPeerId(null);
});

test('a rejected desktop response settles the standalone announcement', async () => {
    jest.useFakeTimers();
    const phone = new TransportStub('phone');
    const settled = jest.fn();
    const dispose = installStandalonePeerBridge(phone, { confirm: async () => () => true, started: () => 7, settled });
    const api = (globalThis as { api?: Record<string, (...args: unknown[]) => unknown> }).api;
    if (!api) throw new Error('Bridge did not install');
    phone.receiveFromPeer(hostHello, 'host');
    const pending = api.getSettings() as Promise<unknown>;
    await flushAsync();
    const sent = phone.sent.find(({ message }) => (message as { channel?: string }).channel === 'get-settings');
    if (!sent) throw new Error('Invoke was not sent');
    phone.receiveFromPeer({ t: 'result', id: (sent.message as { id: number }).id, ok: false, error: 'failed' }, 'host');
    await expect(pending).rejects.toThrow('failed');
    expect(settled).toHaveBeenCalledWith('get-settings', 7, undefined);
    dispose();
    jest.useRealTimers();
    setRemoteConnectionState('connecting');
    setRemoteHostPeerId(null);
});

test.each(['setGlobalDefault', 'setSetting'])(
    'a reconnect between approval and %s dispatch cancels the write',
    async (method) => {
        jest.useFakeTimers();
        const phone = new TransportStub('phone');
        const decision = Promise.withResolvers<void>();
        let generation = 0;
        const dispose = installStandalonePeerBridge(phone, {
            confirm: async () => {
                const before = generation;
                await decision.promise;
                return () => generation === before;
            },
            started: () => 1,
            settled: jest.fn(),
        });
        const api = (globalThis as { api?: Record<string, (...args: unknown[]) => unknown> }).api;
        if (!api) throw new Error('Bridge did not install');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api[method]('boostTime', 10) as Promise<unknown>;
        const reconnect = decision.promise.then(() => {
            setRemoteConnectionState('offline');
            generation++;
            setRemoteConnectionState('connected');
        });
        decision.resolve();
        await reconnect;
        await expect(pending).resolves.toBe(false);
        expect(phone.sent.filter(({ message }) => (message as { t?: string }).t === 'invoke')).toHaveLength(0);
        dispose();
        jest.useRealTimers();
        setRemoteConnectionState('connecting');
        setRemoteHostPeerId(null);
    },
);

test.each([
    ['runVotingCycleForChallenge', 'run-voting-cycle-for-challenge'],
    ['voteAllChallengesManual', 'vote-all-challenges-manual'],
])('standalone %s is sent once and remains unclear after reconnect', async (method, channel) => {
    jest.useFakeTimers();
    const phone = new TransportStub('phone');
    const dispose = installStandalonePeerBridge(phone, {
        confirm: async () => () => true,
        started: () => 1,
        settled: jest.fn(),
    });
    const api = (globalThis as { api?: Record<string, (...args: unknown[]) => unknown> }).api;
    if (!api) throw new Error('Bridge did not install');
    phone.receiveFromPeer(hostHello, 'host');
    const pending = api[method]('challenge') as Promise<unknown>;
    await flushAsync();
    expect(phone.sent.filter(({ message }) => (message as { channel?: string }).channel === channel)).toHaveLength(1);
    phone.emitLeave('host');
    await expect(pending).resolves.toEqual(expect.objectContaining({ success: false, unclear: true }));
    phone.receiveFromPeer(hostHello, 'host');
    expect(phone.sent.filter(({ message }) => (message as { channel?: string }).channel === channel)).toHaveLength(1);
    dispose();
    jest.useRealTimers();
    setRemoteConnectionState('connecting');
    setRemoteHostPeerId(null);
});

describe('installPeerBridge (the phone bridge)', () => {
    let host: TransportStub;
    let phone: TransportStub;
    let api: Record<string, (...args: unknown[]) => unknown>;

    beforeEach(() => {
        // The bridge arms a wait timer when it installs, and the hello repeat is an interval: under fake
        // timers neither outlives the test.
        jest.useFakeTimers();
        setRemoteConnectionState('connecting');
        [host, phone] = TransportStub.pair('host', 'phone');
        installPeerBridge(phone);
        api = (globalThis as { api?: Record<string, (...args: unknown[]) => unknown> }).api ?? {};
    });

    afterEach(() => {
        jest.useRealTimers();
        setRemoteConnectionState('connecting');
        setRemoteHostPeerId(null);
        delete (globalThis as { __autovotePlatformKind?: string }).__autovotePlatformKind;
    });

    const connect = (): void => {
        phone.emitJoin('host');
        host.receiveFromPeer({ t: 'hello', version: APP_VERSION, host: false }, 'phone');
        phone.receiveFromPeer(hostHello, 'host');
    };

    test('the bridge marks the remote platform kind synchronously', () => {
        expect((globalThis as { __autovotePlatformKind?: string }).__autovotePlatformKind).toBe('remote');
    });

    test('an invoke resolves with the host result', async () => {
        connect();
        const pending = api.getSettings() as Promise<unknown>;
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        expect(sent).toBeDefined();
        expect((sent?.message as { channel: string } | undefined)?.channel).toBe('get-settings');
        const id = (sent?.message as { id: number } | undefined)?.id;
        phone.receiveFromPeer({ t: 'result', id, ok: true, result: { hasToken: true } }, 'host');
        await expect(pending).resolves.toEqual({ hasToken: true });
    });

    test('a result that failed rejects with the host error text', async () => {
        connect();
        const pending = api.getSettings() as Promise<unknown>;
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        phone.receiveFromPeer(
            { t: 'result', id: (sent?.message as { id: number } | undefined)?.id, ok: false, error: 'no' },
            'host',
        );
        await expect(pending).rejects.toThrow('no');
    });

    test('an invoke made before the connection completes is sent once the desktop says hello', async () => {
        phone.emitJoin('host');
        const pending = api.getSettings() as Promise<unknown>;
        expect(phone.sent.some(({ message }) => (message as { t: string }).t === 'invoke')).toBe(false);
        phone.receiveFromPeer(hostHello, 'host');
        expect(phone.sent.some(({ message }) => (message as { t: string }).t === 'invoke')).toBe(true);
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        const sentId = (sent?.message as { id: number } | undefined)?.id;
        phone.receiveFromPeer({ t: 'result', id: sentId, ok: true, result: 1 }, 'host');
        await expect(pending).resolves.toBe(1);
    });

    test('a lost reply on a spend channel answers unclear, never a plain failure', async () => {
        connect();
        const pending = api.keyUnlockBoost('c1', true) as Promise<unknown>;
        phone.emitLeave('host');
        const answer = (await pending) as { success: boolean; error: string };
        expect(answer.success).toBe(false);
        expect(answer.error).toContain('unknown');
        expect(answer.error).toContain('before retrying');
    });

    test('a lost bye: the desktop answering "say hello first" settles a spend in flight as unclear, and asks to be taken back', async () => {
        connect();
        const spend = api.keyUnlockBoost('c1', true) as Promise<unknown>;
        const other = api.getSettings() as Promise<unknown>;
        const spendSent = phone.sent.find(
            ({ message }) => (message as { channel?: string }).channel === 'key-unlock-boost',
        );
        const spendId = (spendSent?.message as { id: number } | undefined)?.id;
        phone.sent.length = 0;
        // The host forgot this phone (its bye was lost) and refuses the spend with the hello-first text.
        phone.receiveFromPeer({ t: 'result', id: spendId, ok: false, error: REMOTE_SAY_HELLO_FIRST }, 'host');
        const answer = (await spend) as { success: boolean; error: string };
        expect(answer.success).toBe(false);
        expect(answer.error).toContain('before retrying'); // unclear, not "This is done on the computer"
        await expect(other).rejects.toThrow(/dropped/);
        expect(remoteConnectionState()).toBe('connecting');
        // The phone asks to be taken back, and the hello repeats until the desktop answers.
        expect(
            phone.sent.filter(({ message }) => (message as { t: string }).t === 'hello').map((s) => s.target),
        ).toEqual(['host']);
        jest.advanceTimersByTime(HELLO_RETRY_MS);
        await Promise.resolve();
        expect(phone.sent.filter(({ message }) => (message as { t: string }).t === 'hello')).toHaveLength(2);
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS * 2);
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a "say hello first" result, or any result, for an invoke that is not pending is ignored: no reconnect, the others stay pending', async () => {
        connect();
        const waiting = api.getSettings() as Promise<unknown>;
        let settled = false;
        void waiting.then(
            () => (settled = true),
            () => (settled = true),
        );
        phone.sent.length = 0;
        phone.receiveFromPeer({ t: 'result', id: 9_999, ok: false, error: REMOTE_SAY_HELLO_FIRST }, 'host');
        phone.receiveFromPeer({ t: 'result', id: 9_999, ok: true, result: 'late copy' }, 'host');
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(remoteConnectionState()).toBe('connected');
        expect(phone.sent.filter(({ message }) => (message as { t: string }).t === 'hello')).toEqual([]);
    });

    test('a normal refusal settles only its own invoke: the others stay pending and the page stays connected', async () => {
        connect();
        const refused = api.getSettings() as Promise<unknown>;
        const waiting = api.getSettings() as Promise<unknown>;
        const settled = jest.fn();
        void waiting.then(settled, settled);
        const ids = phone.sent
            .filter(({ message }) => (message as { t: string }).t === 'invoke')
            .map(({ message }) => (message as { id: number }).id);
        phone.sent.length = 0;
        phone.receiveFromPeer({ t: 'result', id: ids[0], ok: false, error: 'Refused remotely: nope.' }, 'host');
        await expect(refused).resolves.toMatchObject({ success: false });
        await flushAsync();
        expect(settled).not.toHaveBeenCalled();
        expect(remoteConnectionState()).toBe('connected');
        // Nothing else happens: no hello is sent again, and no reconnect wait starts.
        expect(phone.sent).toEqual([]);
        jest.advanceTimersByTime(HELLO_RETRY_MS);
        await flushAsync();
        expect(phone.sent).toEqual([]);
    });

    test('a non-spend invoke lost on disconnect reports a failure', async () => {
        connect();
        const pending = api.getSettings() as Promise<unknown>;
        phone.emitLeave('host');
        await expect(pending).rejects.toThrow(/dropped/);
        // A leave is not the end: a tab in the background can be dropped and taken back. It reads connecting
        // until the wait runs out.
        expect(remoteConnectionState()).toBe('connecting');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS);
        expect(remoteConnectionState()).toBe('offline');
    });

    test('a desktop that leaves and returns within the wait reads connecting and then connected, never offline', async () => {
        connect();
        phone.emitLeave('host');
        expect(remoteConnectionState()).toBe('connecting');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS - 1_000);
        expect(remoteConnectionState()).toBe('connecting');
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS * 2);
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a second leave restarts the wait rather than stacking another', () => {
        connect();
        phone.emitLeave('host');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS - 1_000);
        phone.emitJoin('host');
        phone.emitLeave('host');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS - 1_000);
        expect(remoteConnectionState()).toBe('connecting');
        jest.advanceTimersByTime(1_000);
        expect(remoteConnectionState()).toBe('offline');
    });

    test('in-flight invokes are never replayed after a reconnect', async () => {
        connect();
        const pending = api.getSettings() as Promise<unknown>;
        phone.emitLeave('host');
        await expect(pending).rejects.toThrow();
        // The desktop comes back; the bridge says hello again but sends no old invoke.
        phone.sent.length = 0;
        connect();
        expect(phone.sent.every(({ message }) => (message as { t: string }).t === 'hello')).toBe(true);
        const later = api.getSettings() as Promise<unknown>;
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        const sentId = (sent?.message as { id: number } | undefined)?.id;
        expect(sentId).toBeDefined();
        phone.receiveFromPeer({ t: 'result', id: sentId, ok: true, result: 2 }, 'host');
        await expect(later).resolves.toBe(2);
    });

    test('a spend whose send itself fails answers unclear too', async () => {
        connect();
        phone.sent.length = 0;
        phone.failNextSendOnce();
        const answer = (await api.joinChallenge('c1', true)) as { success: boolean; error: string };
        expect(answer.success).toBe(false);
        expect(answer.error).toContain('before retrying');
    });

    test('a non-spend send that fails mid-flight reports the failure', async () => {
        connect();
        phone.sent.length = 0;
        phone.failNextSendOnce();
        await expect(api.getSettings()).rejects.toThrow(/dropped/);
        expect(remoteConnectionState()).toBe('connected');
    });

    test('the turbo alias rides its channel, an event reaches its listener, and a non-host hello is ignored', async () => {
        connect();
        // The alias-only method: applyTurbo → apply-turbo-to-entry (a spend).
        const pending = api.applyTurbo('c1', 'e1') as Promise<unknown>;
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        expect((sent?.message as { channel: string } | undefined)?.channel).toBe('apply-turbo-to-entry');
        phone.receiveFromPeer(
            { t: 'result', id: (sent?.message as { id: number } | undefined)?.id, ok: true, result: null },
            'host',
        );
        await expect(pending).resolves.toBeNull();

        // An event method subscribes by channel name and receives the host's payload.
        const seen: unknown[] = [];
        const unsubscribe = api.onLogMessage((payload: unknown) => seen.push(payload)) as () => void;
        phone.receiveFromPeer({ t: 'event', channel: 'log-message', payload: { seq: 1 } }, 'host');
        expect(seen).toEqual([{ seq: 1 }]);
        unsubscribe();

        // A non-host hello while already connected: no state change.
        phone.receiveFromPeer({ t: 'hello', version: APP_VERSION, host: false }, 'fellow');
        expect(remoteConnectionState()).toBe('connected');

        // A repeat hello from the already-known desktop changes nothing.
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');

        // An event on a channel nobody subscribes to is dropped.
        phone.receiveFromPeer({ t: 'event', channel: 'update-error', payload: {} }, 'host');
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a non-host hello while already connected changes nothing, and an undefined argument travels tagged', async () => {
        connect();
        // A fellow phone announcing itself: not the desktop, no state change.
        phone.receiveFromPeer({ t: 'hello', version: APP_VERSION, host: false }, 'fellow');
        expect(remoteConnectionState()).toBe('connected');

        // A top-level undefined argument travels as null + its index, and the result resolves.
        const pending = api.setSetting('mock', undefined) as Promise<unknown>;
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        expect((sent?.message as { undefinedAt?: number[] } | undefined)?.undefinedAt).toEqual([1]);
        phone.receiveFromPeer(
            { t: 'result', id: (sent?.message as { id: number } | undefined)?.id, ok: true, result: true },
            'host',
        );
        await expect(pending).resolves.toBe(true);
    });

    test('a malformed message and a result for an unknown id change nothing', () => {
        connect();
        phone.sent.length = 0;
        phone.receiveFromPeer({ t: 'explosion' }, 'host');
        phone.receiveFromPeer({ t: 'result', id: 9999, ok: true, result: 1 }, 'host');
        expect(phone.sent).toHaveLength(0);
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a fellow phone leaving does not read offline', () => {
        connect();
        phone.emitJoin('fellow');
        phone.receiveFromPeer({ t: 'hello', version: APP_VERSION, host: false }, 'fellow');
        phone.emitLeave('fellow');
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a send that rejects after the invoke was already settled changes nothing', async () => {
        connect();
        phone.failNextSendOnce();
        const pending = api.getSettings() as Promise<unknown>;
        // The bye settles the pending invoke first; the send's rejection lands afterwards.
        phone.receiveFromPeer({ t: 'bye' }, 'host');
        await expect(pending).rejects.toThrow(/dropped/);
        await flushAsync();
        expect(remoteConnectionState()).toBe('offline');
    });

    test('every generated invoke method sends its channel', async () => {
        connect();
        const { invokeChannels, kebabToCamel } =
            require('../../src/ts/core/ipc/manifest') as typeof import('../../src/ts/core/ipc/manifest');
        for (const channel of invokeChannels) {
            if (LOCAL_CHANNELS.has(channel)) continue;
            phone.sent.length = 0;
            const send = api[kebabToCamel(channel)] as () => Promise<unknown>;
            const pending = send();
            const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
            expect((sent?.message as { channel: string } | undefined)?.channel).toBe(channel);
            phone.receiveFromPeer(
                { t: 'result', id: (sent?.message as { id: number } | undefined)?.id, ok: true, result: 1 },
                'host',
            );
            await expect(pending).resolves.toBe(1);
        }
    });

    test('a spend issued while the desktop has never said hello fails at once and never sends later', async () => {
        phone.emitJoin('host');
        // Never sent: a plain failure, not the unclear answer of a lost in-flight reply.
        await expect(api.keyUnlockBoost('c1', true)).rejects.toThrow(/dropped/);
        // The desktop arrives: nothing queued fires.
        phone.sent.length = 0;
        phone.receiveFromPeer(hostHello, 'host');
        expect(phone.sent.every(({ message }) => (message as { t: string }).t === 'hello')).toBe(true);
    });

    test('a non-spend issued after a connection loss fails immediately instead of queuing', async () => {
        connect();
        phone.emitLeave('host');
        const pending = api.getSettings() as Promise<unknown>;
        await expect(pending).rejects.toThrow(/dropped/);
        // The desktop comes back: still no queued invoke.
        phone.sent.length = 0;
        connect();
        expect(phone.sent.every(({ message }) => (message as { t: string }).t === 'hello')).toBe(true);
    });

    test('the phone log view pulls its backlog over the bridge through the allowed get-log-backlog', async () => {
        connect();
        const backlog = [
            { seq: 1, level: 'INFO', message: 'first' },
            { seq: 2, level: 'WARN', message: 'second' },
        ];
        const pending = api.getLogBacklog() as Promise<unknown>;
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        expect((sent?.message as { channel: string } | undefined)?.channel).toBe('get-log-backlog');
        phone.receiveFromPeer(
            { t: 'result', id: (sent?.message as { id: number } | undefined)?.id, ok: true, result: backlog },
            'host',
        );
        await expect(pending).resolves.toEqual(backlog);
    });

    test('the hello repeats until the desktop answers, then stops', async () => {
        jest.useFakeTimers();
        try {
            const hostReceived: unknown[] = [];
            host.onMessage((_peerId, raw) => hostReceived.push(raw));
            // The first announce is dropped on the wire: pushed locally, never delivered.
            phone.failNextSendOnce();
            phone.emitJoin('host');
            await Promise.resolve();
            expect(hostReceived).toHaveLength(0);

            // The retry lands.
            jest.advanceTimersByTime(HELLO_RETRY_MS);
            await Promise.resolve();
            expect(hostReceived.length).toBeGreaterThanOrEqual(1);

            // The desktop answers: the repeat stops.
            phone.receiveFromPeer(hostHello, 'host');
            expect(remoteConnectionState()).toBe('connected');
            const after = hostReceived.length;
            jest.advanceTimersByTime(HELLO_RETRY_MS * 3);
            await Promise.resolve();
            expect(hostReceived.length).toBe(after);
        } finally {
            jest.useRealTimers();
        }
    });

    test('a host bye settles the pending invokes and reads offline', async () => {
        connect();
        const pending = api.getSettings() as Promise<unknown>;
        phone.receiveFromPeer({ t: 'bye' }, 'host');
        await expect(pending).rejects.toThrow(/dropped/);
        expect(remoteConnectionState()).toBe('offline');
    });

    test("the desktop's peer id is published for the remote controller and cleared on a loss", () => {
        connect();
        expect(remoteHostPeerId()).toBe('host');
        phone.emitLeave('host');
        expect(remoteHostPeerId()).toBe(null);
    });

    test('only the desktop hello (host: true) connects; a fellow phone does not', () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(fellowHello, 'fellow-phone');
        expect(remoteConnectionState()).toBe('connecting');
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');
    });

    describe('a desktop of another link version', () => {
        test('stops the attempted session, ignores every later callback, and keeps the computer-update notice', async () => {
            const hostReceived: unknown[] = [];
            host.onMessage((_peerId, raw) => hostReceived.push(raw));
            const leave = jest.spyOn(phone, 'leave').mockRejectedValueOnce(new Error('leave failed'));
            phone.emitJoin('host');
            const pending = api.getSettings() as Promise<unknown>;
            try {
                phone.receiveFromPeer(
                    { t: 'hello', version: '0.0.1', protocolVersion: PROTOCOL_VERSION, linkVersion: 1, host: true },
                    'host',
                );
                await flushAsync();
                expect(leave).toHaveBeenCalledTimes(1);
                expect(remoteConnectionState()).toBe('update');
                await expect(pending).rejects.toThrow('connection');
                await expect(api.getSettings()).rejects.toThrow('connection');

                const after = phone.sent.length;
                phone.emitLeave('host');
                phone.emitPathChange('host', 'relay');
                phone.emitJoinError(
                    'could not connect to peer host after exchanging SDP; configure TURN servers',
                    'host',
                );
                phone.receiveFromPeer({ t: 'result', id: 0, ok: true, result: 'late' }, 'host');
                phone.emitJoin('new-host');
                phone.receiveFromPeer(hostHello, 'new-host');
                firePage('pageshow', true);
                jest.advanceTimersByTime(HELLO_RETRY_MS * 3 + HOST_ANSWER_TIMEOUT_MS);
                await flushAsync();

                expect(remoteConnectionState()).toBe('update');
                expect(remoteHostPeerId()).toBeNull();
                expect(remoteHostPath()).toBe('direct');
                expect(
                    phone.sent
                        .slice(after)
                        .filter(({ message }) => ['hello', 'invoke'].includes((message as { t: string }).t)),
                ).toEqual([]);
                expect(hostReceived).toHaveLength(after);
            } finally {
                leave.mockRestore();
            }
        });

        test('a mismatched accepted host settles an already-sent spend as unclear', async () => {
            connect();
            phone.sent.length = 0;
            const spend = api.keyUnlockBoost('c1', true) as Promise<unknown>;
            expect(phone.sent.some(({ message }) => (message as { t: string }).t === 'invoke')).toBe(true);
            phone.receiveFromPeer({ ...hostHello, linkVersion: LINK_VERSION - 1 }, 'host');
            const answer = (await spend) as { success: boolean; error: string };
            expect(answer.success).toBe(false);
            expect(answer.error).toContain('before retrying');
            expect(remoteConnectionState()).toBe('update');
        });

        test('a desktop that speaks link version 3 gets the computer-update notice from this page', async () => {
            phone.emitJoin('host');
            phone.receiveFromPeer({ ...hostHello, linkVersion: 3 }, 'host');
            await flushAsync();
            expect(phone.left).toBe(true);
            expect(remoteConnectionState()).toBe('update');
        });

        test('a newer desktop stops the attempted session with the app-update notice', async () => {
            phone.emitJoin('host');
            phone.receiveFromPeer({ ...hostHello, linkVersion: LINK_VERSION + 1 }, 'host');
            await flushAsync();
            expect(phone.left).toBe(true);
            expect(remoteConnectionState()).toBe('update-this');
        });

        test('once a desktop is accepted, another peer announcing another version changes nothing', async () => {
            phone.emitJoin('host');
            phone.receiveFromPeer(hostHello, 'host');
            phone.emitJoin('other');
            phone.receiveFromPeer(
                { t: 'hello', version: '0.0.1', protocolVersion: PROTOCOL_VERSION, linkVersion: 1, host: true },
                'other',
            );
            await flushAsync();
            expect(phone.left).toBe(false);
            expect(remoteConnectionState()).toBe('connected');
        });

        test('a desktop hello without a link version is dropped: no redirect, nothing stored', async () => {
            phone.emitJoin('host');
            phone.receiveFromPeer(
                { t: 'hello', version: '1.15.0', protocolVersion: PROTOCOL_VERSION, host: true },
                'host',
            );
            await flushAsync();
            expect(remoteConnectionState()).toBe('connecting');
        });

        test('a desktop of another app version and the same link version is accepted', async () => {
            phone.emitJoin('host');
            phone.receiveFromPeer({ ...hostHello, version: '0.0.1' }, 'host');
            await flushAsync();
            expect(remoteConnectionState()).toBe('connected');
        });
    });

    test('a matching desktop connects', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        await flushAsync();
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a join failure on the SDP exchange says to try Wi-Fi; a wrong password reads as offline', () => {
        phone.emitJoinError('could not connect to peer abc after exchanging SDP; configure TURN servers');
        expect(remoteConnectionState()).toBe('network');
        setRemoteConnectionState('connecting');
        phone.emitJoinError('incorrect room password when decrypting offer');
        expect(remoteConnectionState()).toBe('offline');
    });

    test('events from the host reach the subscribers', () => {
        connect();
        const seen: unknown[] = [];
        const unsubscribe = api.onSettingsChanged((payload: unknown) => seen.push(payload)) as () => void;
        phone.receiveFromPeer({ t: 'event', channel: 'settings-changed', payload: { mock: true } }, 'host');
        expect(seen).toEqual([{ mock: true }]);
        unsubscribe();
        phone.receiveFromPeer({ t: 'event', channel: 'settings-changed', payload: { mock: false } }, 'host');
        expect(seen).toEqual([{ mock: true }]);
    });

    test('the local channels act in the phone and are never sent', async () => {
        connect();
        phone.sent.length = 0;
        const open = globalThis.open;
        const opened: string[] = [];
        (globalThis as { open: unknown }).open = (url: string) => {
            opened.push(url);
            return null;
        };
        const location = (globalThis as { location?: unknown }).location;
        (globalThis as { location?: unknown }).location = { reload: () => undefined };
        try {
            await expect(api.openExternalUrl('https://example.com')).resolves.toEqual({ success: true });
            await expect(api.openExternalUrl('file:///etc/passwd')).resolves.toEqual({
                success: false,
                error: expect.stringContaining('https'),
            });
            await expect(api.reloadWindow()).resolves.toEqual({ success: true });
            await expect(api.refreshMenu()).resolves.toEqual({ success: true });
        } finally {
            (globalThis as { open: unknown }).open = open;
            (globalThis as { location?: unknown }).location = location;
        }
        expect(opened).toEqual(['https://example.com']);
        expect(phone.sent).toHaveLength(0);
    });

    test('logout is refused in the phone: the account lives on the desktop', async () => {
        await expect(api.logout()).rejects.toThrow(/computer/);
        expect(() => api.login()).toThrow(/computer/);
    });
});

describe('installPeerBridge: which peer counts', () => {
    let host: TransportStub;
    let phone: TransportStub;
    let api: Record<string, (...args: unknown[]) => unknown>;
    const SDP_FAILURE = 'could not connect to peer abc after exchanging SDP; configure TURN servers';

    beforeEach(() => {
        jest.useFakeTimers();
        setRemoteConnectionState('connecting');
        [host, phone] = TransportStub.pair('host', 'phone');
        installPeerBridge(phone);
        api = (globalThis as { api?: Record<string, (...args: unknown[]) => unknown> }).api ?? {};
    });

    afterEach(() => {
        jest.useRealTimers();
        setRemoteConnectionState('connecting');
        setRemoteHostPeerId(null);
        delete (globalThis as { __autovotePlatformKind?: string }).__autovotePlatformKind;
    });

    const invokeId = (): number => {
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        return (sent?.message as { id: number } | undefined)?.id ?? -1;
    };

    test('a result, an event and a bye from a fellow phone are ignored', async () => {
        phone.emitJoin('host');
        phone.emitJoin('fellow');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.getSettings() as Promise<unknown>;
        const id = invokeId();
        const seen: unknown[] = [];
        api.onSettingsChanged((payload: unknown) => seen.push(payload));

        phone.receiveFromPeer({ t: 'result', id, ok: true, result: 'forged' }, 'fellow');
        phone.receiveFromPeer({ t: 'event', channel: 'settings-changed', payload: { forged: true } }, 'fellow');
        phone.receiveFromPeer({ t: 'bye' }, 'fellow');
        expect(seen).toEqual([]);
        expect(remoteConnectionState()).toBe('connected');

        phone.receiveFromPeer({ t: 'result', id, ok: true, result: 'real' }, 'host');
        await expect(pending).resolves.toBe('real');
    });

    test("a fellow phone's join error after the desktop answered keeps the session up", async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.getSettings() as Promise<unknown>;
        // The fellow phone never joined: trystero reports its failed attempt with its id, and it was
        // never a candidate for the desktop.
        phone.emitJoinError(SDP_FAILURE, 'fellow');
        expect(remoteConnectionState()).toBe('connected');
        phone.receiveFromPeer({ t: 'result', id: invokeId(), ok: true, result: 1 }, 'host');
        await expect(pending).resolves.toBe(1);
    });

    test('a join error for a stranger does not end a connected session, even with a fellow phone around', async () => {
        // The desktop is connected; a fellow phone joins and announces itself as no desktop; then a
        // stranger's join attempt fails. trystero reports the failure with the stranger's id — a peer
        // that never joined was never a candidate, so the session stays up.
        phone.emitJoin('fellow');
        phone.receiveFromPeer(hostHello, 'host');
        phone.receiveFromPeer(fellowHello, 'fellow');
        expect(remoteConnectionState()).toBe('connected');
        const pending = api.getSettings() as Promise<unknown>;
        phone.emitJoinError(SDP_FAILURE, 'stranger');
        expect(remoteConnectionState()).toBe('connected');
        phone.receiveFromPeer({ t: 'result', id: invokeId(), ok: true, result: 1 }, 'host');
        await expect(pending).resolves.toBe(1);
    });

    test("a fellow phone's join error before the desktop answers keeps waiting and keeps announcing", async () => {
        const hostReceived: unknown[] = [];
        host.onMessage((_peerId, raw) => hostReceived.push(raw));
        phone.emitJoin('host');
        // The fellow phone never joined: trystero reports its failed attempt with its id.
        phone.emitJoinError(SDP_FAILURE, 'fellow');
        expect(remoteConnectionState()).toBe('connecting');

        // The announce to the desktop still repeats, and its answer still connects.
        const before = hostReceived.length;
        jest.advanceTimersByTime(HELLO_RETRY_MS);
        await Promise.resolve();
        expect(hostReceived.length).toBeGreaterThan(before);
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a desktop SDP failure with no candidate left before the first connect reads as the connection failing', () => {
        // A second phone is open in the room: it joins and announces itself as no desktop, so it is
        // no candidate. The desktop peer never joins; its join attempt fails instead. With nobody
        // left who could still be the desktop, the page reads the connection as failing.
        phone.emitJoin('fellow');
        phone.receiveFromPeer(fellowHello, 'fellow');
        phone.emitJoinError(SDP_FAILURE, 'host');
        expect(remoteConnectionState()).toBe('network');
    });

    test("an announced fellow phone's SDP failure ends nothing", () => {
        // The fellow announces itself as no desktop, so it leaves the candidate set; its own
        // connection trouble on cellular says nothing about the desktop's reachability, and the
        // wait for the desktop goes on.
        phone.emitJoin('fellow');
        phone.receiveFromPeer(fellowHello, 'fellow');
        phone.emitJoinError(SDP_FAILURE, 'fellow');
        expect(remoteConnectionState()).toBe('connecting');
    });

    test('a fellow phone leaving before the desktop answers keeps waiting; the last peer leaving reads offline', async () => {
        const hostReceived: unknown[] = [];
        host.onMessage((_peerId, raw) => hostReceived.push(raw));
        phone.emitJoin('host');
        phone.emitJoin('fellow');
        phone.emitLeave('fellow');
        expect(remoteConnectionState()).toBe('connecting');
        const before = hostReceived.length;
        jest.advanceTimersByTime(HELLO_RETRY_MS);
        await Promise.resolve();
        expect(hostReceived.length).toBeGreaterThan(before);
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');

        // And once connected, the desktop's own leave is what ends it (after the wait for a return).
        phone.emitLeave('host');
        expect(remoteConnectionState()).toBe('connecting');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS);
        expect(remoteConnectionState()).toBe('offline');
    });

    test('a leave before the desktop answered, with nobody left, waits and then reads offline', () => {
        phone.emitJoin('host');
        phone.emitLeave('host');
        expect(remoteConnectionState()).toBe('connecting');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS);
        expect(remoteConnectionState()).toBe('offline');
    });

    test("an announced fellow phone's leave ends nothing; the desktop still connects and resolves the held invoke", async () => {
        phone.emitJoin('fellow');
        const pending = api.getSettings() as Promise<unknown>;
        const settled = jest.fn();
        void pending.then(settled, settled);
        // The fellow announces itself as no desktop: it is out of the candidate set from here on.
        phone.receiveFromPeer(fellowHello, 'fellow');
        phone.emitLeave('fellow');
        await flushAsync();
        // The leave is a fellow phone's, not the desktop's: the wait goes on, the held invoke stays.
        expect(settled).not.toHaveBeenCalled();
        expect(remoteConnectionState()).toBe('connecting');

        // The desktop arrives, the held invoke goes out, and its answer resolves it.
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        phone.receiveFromPeer(
            { t: 'result', id: (sent?.message as { id: number } | undefined)?.id, ok: true, result: 1 },
            'host',
        );
        await expect(pending).resolves.toBe(1);
    });

    test("an announced fellow phone's SDP failure ends nothing; the desktop still connects and resolves the held invoke", async () => {
        const hostReceived: unknown[] = [];
        host.onMessage((_peerId, raw) => hostReceived.push(raw));
        phone.emitJoin('host');
        phone.emitJoin('fellow');
        const pending = api.getSettings() as Promise<unknown>;
        const settled = jest.fn();
        void pending.then(settled, settled);
        // The fellow announces itself as no desktop: it is out of the candidate set from here on.
        phone.receiveFromPeer(fellowHello, 'fellow');
        phone.emitJoinError(SDP_FAILURE, 'fellow');
        await flushAsync();
        // The failure is a fellow phone's, not the desktop's: the wait goes on, the held invoke stays.
        expect(settled).not.toHaveBeenCalled();
        expect(remoteConnectionState()).toBe('connecting');

        // The announce to the desktop still repeats.
        const before = hostReceived.length;
        jest.advanceTimersByTime(HELLO_RETRY_MS);
        await Promise.resolve();
        expect(hostReceived.length).toBeGreaterThan(before);

        // The desktop arrives, the held invoke goes out, and its answer resolves it.
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');
        const sent = phone.sent.find(({ message }) => (message as { t: string }).t === 'invoke');
        phone.receiveFromPeer(
            { t: 'result', id: (sent?.message as { id: number } | undefined)?.id, ok: true, result: 1 },
            'host',
        );
        await expect(pending).resolves.toBe(1);
    });

    test('no answer within the wait reads offline, and a desktop that answers later still connects', async () => {
        const hostReceived: unknown[] = [];
        host.onMessage((_peerId, raw) => hostReceived.push(raw));
        phone.emitJoin('host');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS);
        expect(remoteConnectionState()).toBe('offline');
        // The repeat keeps running through the offline state.
        const before = hostReceived.length;
        jest.advanceTimersByTime(HELLO_RETRY_MS);
        await Promise.resolve();
        expect(hostReceived.length).toBeGreaterThan(before);
        phone.receiveFromPeer(hostHello, 'host');
        expect(remoteConnectionState()).toBe('connected');
    });

    test('the wait runs out only on a page that is still connecting', () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS);
        expect(remoteConnectionState()).toBe('connected');
    });

    test("a refused channel resolves as a handler failure in the phone's language, not as the protocol text", async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.wipeLocalData() as Promise<unknown>;
        phone.receiveFromPeer(
            {
                t: 'result',
                id: invokeId(),
                ok: false,
                error: 'Refused remotely: Local data is deleted on the computer.',
            },
            'host',
        );
        await expect(pending).resolves.toEqual({
            success: false,
            error: 'This is done on the computer.',
            errorKey: 'errors.remoteRefused',
        });
    });

    test('a channel this page offers that the desktop refuses says to update the app on the computer', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        // get-active-challenges is on this page's own allowlist, so the desktop refusing it is an older desktop.
        const pending = api.getActiveChallenges() as Promise<unknown>;
        phone.receiveFromPeer(
            {
                t: 'result',
                id: invokeId(),
                ok: false,
                error: 'Refused remotely: The channel is not part of the remote surface.',
            },
            'host',
        );
        await expect(pending).resolves.toEqual({
            success: false,
            error: 'Update the app on your computer to use this.',
            errorKey: 'errors.remoteUpdateComputer',
        });
    });

    test('an allowed channel with allowed arguments that the desktop refuses still says to update (set-setting with an ordinary key)', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.setSetting('mock', true) as Promise<unknown>;
        phone.receiveFromPeer(
            {
                t: 'result',
                id: invokeId(),
                ok: false,
                error: 'Refused remotely: The channel is not part of the remote surface.',
            },
            'host',
        );
        await expect(pending).resolves.toEqual({
            success: false,
            error: 'Update the app on your computer to use this.',
            errorKey: 'errors.remoteUpdateComputer',
        });
    });

    test('a refused set-setting of the auto-vote key says it is done on the computer: an update would not help', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.setSetting('autovoteRunning', true) as Promise<unknown>;
        phone.receiveFromPeer(
            {
                t: 'result',
                id: invokeId(),
                ok: false,
                error: 'Refused remotely: The auto-vote switch is not a setting — use the Start and Stop controls.',
            },
            'host',
        );
        await expect(pending).resolves.toEqual({
            success: false,
            error: 'This is done on the computer.',
            errorKey: 'errors.remoteRefused',
        });
    });

    test('a refused save-settings that carries the auto-vote key says it is done on the computer', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.saveSettings({ autovoteRunning: true }) as Promise<unknown>;
        phone.receiveFromPeer(
            {
                t: 'result',
                id: invokeId(),
                ok: false,
                error: 'Refused remotely: The auto-vote switch is not a setting — use the Start and Stop controls.',
            },
            'host',
        );
        await expect(pending).resolves.toEqual({
            success: false,
            error: 'This is done on the computer.',
            errorKey: 'errors.remoteRefused',
        });
    });

    test('a result too large for the phone rejects with its own text', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.getSettings() as Promise<unknown>;
        phone.receiveFromPeer(
            { t: 'result', id: invokeId(), ok: false, error: REMOTE_RESULT_TOO_LARGE, reason: 'too-large' },
            'host',
        );
        await expect(pending).rejects.toThrow(/too large/);
    });

    test('a result too large on a spend channel answers unclear instead of failing', async () => {
        // The invoke already ran on the desktop — only its answer was too big. A retry could spend twice.
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        const pending = api.applyTurbo('c1', 'e1') as Promise<unknown>;
        phone.receiveFromPeer(
            { t: 'result', id: invokeId(), ok: false, error: REMOTE_RESULT_TOO_LARGE, reason: 'too-large' },
            'host',
        );
        await expect(pending).resolves.toEqual({
            success: false,
            error: expect.stringContaining('before retrying'),
            unclear: true,
        });
    });

    test('an unsendable result rejects with its own text on a read channel and answers unclear on a spend', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        // A read: nothing ran that a retry could repeat, so the failure text is right.
        const pending = api.getSettings() as Promise<unknown>;
        phone.receiveFromPeer(
            { t: 'result', id: invokeId(), ok: false, error: REMOTE_RESULT_UNSENDABLE, reason: 'unsendable' },
            'host',
        );
        await expect(pending).rejects.toThrow("The computer's answer could not be sent. Do this on the computer.");

        // A spend: the desktop may have run it before the answer failed to go out — unclear, never a failure.
        phone.sent.length = 0;
        const spend = api.joinChallenge('c1', true) as Promise<unknown>;
        phone.receiveFromPeer(
            { t: 'result', id: invokeId(), ok: false, error: REMOTE_RESULT_UNSENDABLE, reason: 'unsendable' },
            'host',
        );
        await expect(spend).resolves.toEqual({
            success: false,
            error: expect.stringContaining('before retrying'),
            unclear: true,
        });
    });

    describe("the host's effective projections", () => {
        const connect = (): void => {
            phone.emitJoin('host');
            phone.receiveFromPeer(hostHello, 'host');
        };

        test('reach the listeners once each: a stale or repeated revision is dropped, and only the host counts', () => {
            connect();
            const presentation = jest.fn();
            const effective = jest.fn();
            (api.onEffectivePresentationChanged as (callback: (payload: unknown) => void) => unknown)(presentation);
            (api.onEffectiveSettingsChanged as (callback: (payload: unknown) => void) => unknown)(effective);
            const shown = { revision: 3, available: true, theme: 'dark', language: 'en', reason: null };
            phone.receiveFromPeer({ t: 'event', channel: 'effective-presentation-changed', payload: shown }, 'host');
            phone.receiveFromPeer({ t: 'event', channel: 'effective-presentation-changed', payload: shown }, 'host');
            phone.receiveFromPeer(
                { t: 'event', channel: 'effective-presentation-changed', payload: { ...shown, revision: 2 } },
                'host',
            );
            phone.receiveFromPeer(
                { t: 'event', channel: 'effective-presentation-changed', payload: { ...shown, revision: 9 } },
                'fellow',
            );
            expect(presentation).toHaveBeenCalledTimes(1);
            expect(presentation).toHaveBeenCalledWith(shown);
            const projected = { revision: 1, subject: 'installation', generation: 0, values: {} };
            phone.receiveFromPeer({ t: 'event', channel: 'effective-settings-changed', payload: projected }, 'host');
            phone.receiveFromPeer({ t: 'event', channel: 'effective-settings-changed', payload: 'nonsense' }, 'host');
            expect(effective).toHaveBeenCalledTimes(1);
            expect(effective).toHaveBeenCalledWith(projected);
        });

        test("the page reads what the computer paints through the bridge, and the read answer keeps the phone's own choices", async () => {
            connect();
            expect(readHostPresentation()).toBeNull();
            await expect(api.setSetting('theme', 'dark')).resolves.toBe(true);
            phone.receiveFromPeer(
                {
                    t: 'event',
                    channel: 'effective-presentation-changed',
                    payload: { revision: 4, available: true, theme: 'host-theme', language: 'en', reason: null },
                },
                'host',
            );
            expect(readHostPresentation()).toEqual({
                revision: 4,
                available: true,
                theme: 'host-theme',
                language: 'en',
            });

            const read = api.getEffectivePresentation() as Promise<unknown>;
            const sentRead = phone.sent.filter(
                ({ message }) => (message as { channel?: string }).channel === 'get-effective-presentation',
            );
            phone.receiveFromPeer(
                {
                    t: 'result',
                    id: (sentRead[sentRead.length - 1].message as { id: number }).id,
                    ok: true,
                    result: {
                        success: true,
                        revision: 5,
                        available: true,
                        theme: 'host-two',
                        language: 'en',
                        reason: null,
                    },
                },
                'host',
            );
            await expect(read).resolves.toMatchObject({ revision: 5, theme: 'dark' });
            expect(readHostPresentation()).toMatchObject({ revision: 5, theme: 'host-two' });
        });

        test('the current projection is an ordinary read, which a reconnected phone asks for itself', () => {
            connect();
            void api.getEffectivePresentation();
            expect(phone.sent.map(({ message }) => (message as { channel: string }).channel)).toContain(
                'get-effective-presentation',
            );
        });
    });

    describe('effects, request identity and connection loss', () => {
        const ID = /^[0-9a-f]{32}$/;
        const connect = (): void => {
            phone.emitJoin('host');
            phone.receiveFromPeer(hostHello, 'host');
        };
        const invokes = () =>
            phone.sent
                .map(
                    ({ message }) =>
                        message as {
                            t: string;
                            id: number;
                            channel: string;
                            requestId?: string;
                            expectedRevision?: number;
                        },
                )
                .filter((message) => message.t === 'invoke');

        test('an effect is refused before the host says hello and never queued; a read waits and is sent at hello', async () => {
            phone.emitJoin('host');
            const effect = api.pauseScenario('c1') as Promise<unknown>;
            const spend = api.joinChallenge('c1', true) as Promise<unknown>;
            const read = api.getInstallationScenario() as Promise<unknown>;
            await expect(effect).rejects.toThrow('The connection to your computer dropped.');
            await expect(spend).rejects.toThrow('The connection to your computer dropped.');
            expect(invokes()).toHaveLength(0);
            phone.receiveFromPeer(hostHello, 'host');
            expect(invokes().map((message) => message.channel)).toEqual(['get-installation-scenario']);
            phone.receiveFromPeer({ t: 'result', id: invokes()[0].id, ok: true, result: { success: true } }, 'host');
            await expect(read).resolves.toEqual({ success: true });
        });

        test('a scenario change carries a fresh request identity; a read and an unrelated write carry none', () => {
            connect();
            void api.pauseScenario('c1');
            void api.pauseScenario('c1');
            void api.getInstallationScenario();
            void api.setSetting('theme', 'dark');
            const sent = invokes();
            expect(sent.map((message) => message.requestId)).toEqual([
                expect.stringMatching(ID),
                expect.stringMatching(ID),
                undefined,
                undefined,
            ]);
            expect(sent[0].requestId).not.toBe(sent[1].requestId);
        });

        test('the revision the host answered for a target is what the next change to it expects', async () => {
            connect();
            const first = api.pauseScenario('c1') as Promise<unknown>;
            const { id, requestId } = invokes()[0] as { id: number; requestId: string };
            expect(invokes()[0].expectedRevision).toBeUndefined();
            phone.receiveFromPeer(
                {
                    t: 'result',
                    id,
                    ok: true,
                    result: { success: true },
                    control: { requestId, target: 'c1', revision: 3 },
                },
                'host',
            );
            await first;
            void api.resumeScenario('c1');
            void api.resumeScenario('c2');
            const [, second, other] = invokes();
            expect(second.expectedRevision).toBe(3);
            expect(other.expectedRevision).toBeUndefined();
        });

        test('a stale refusal brings the revision the target stands at now, which the next change to it expects', async () => {
            connect();
            const stale = api.pauseScenario('c1') as Promise<unknown>;
            const { id, requestId } = invokes()[0] as { id: number; requestId: string };
            phone.receiveFromPeer(
                {
                    t: 'result',
                    id,
                    ok: true,
                    result: { success: false, error: 'stale', revision: 7 },
                    control: { requestId, target: 'c1', revision: 7 },
                },
                'host',
            );
            await expect(stale).resolves.toEqual({ success: false, error: 'stale', revision: 7 });
            void api.pauseScenario('c1');
            expect(invokes()[1].expectedRevision).toBe(7);
        });

        test('an owner the host will not change is the host’s own answer, not an old-computer refusal', async () => {
            connect();
            const refused = api.setInstallationScenario('Plan', 'cli', 3) as Promise<unknown>;
            const { id } = invokes()[0] as { id: number };
            phone.receiveFromPeer(
                { t: 'result', id, ok: true, result: { success: false, error: 'owner-policy', generation: 3 } },
                'host',
            );
            await expect(refused).resolves.toEqual({ success: false, error: 'owner-policy', generation: 3 });
        });

        test('a loss after the send is unclear and carries the identity to ask about; nothing is sent again after the reconnect', async () => {
            connect();
            const lost = api.pauseScenario('c1') as Promise<{
                success: boolean;
                unclear: boolean;
                requestId: string;
                error: string;
            }>;
            const { requestId } = invokes()[0] as { requestId: string };
            phone.emitLeave('host');
            const answer = await lost;
            expect(answer).toEqual({
                success: false,
                unclear: true,
                requestId,
                error: expect.not.stringMatching(/currency|spent|coin/i),
            });
            expect(answer.error).toContain('result is unknown');
            // The reconnect re-sends nothing; the status is asked as a read, by identity.
            phone.emitJoin('host');
            phone.receiveFromPeer(hostHello, 'host');
            expect(invokes()).toHaveLength(1);
            void api.getScenarioRequestStatus({ requestId });
            expect(invokes()[1]).toMatchObject({ channel: 'get-scenario-request-status', args: [{ requestId }] });
        });

        test('a send that fails is unclear with its identity too', async () => {
            connect();
            phone.failNextSendOnce();
            await expect(api.setPhotoPool('p', ['1'])).resolves.toMatchObject({
                success: false,
                unclear: true,
                requestId: expect.stringMatching(ID),
            });
        });

        test('a too-large or unsendable answer to a scenario change is unclear with its identity', async () => {
            connect();
            const pending = api.deletePhotoPool('p') as Promise<unknown>;
            phone.receiveFromPeer(
                { t: 'result', id: invokes()[0].id, ok: false, error: REMOTE_RESULT_TOO_LARGE, reason: 'too-large' },
                'host',
            );
            await expect(pending).resolves.toMatchObject({ unclear: true, requestId: invokes()[0].requestId });
        });

        test('a generic write that carries the scenario key is a scenario change, with an identity', () => {
            connect();
            void api.setSetting('scenario', 'x');
            void api.saveSettings({ challengeSettings: { 1: { values: { scenario: 'x' } } } });
            expect(invokes().map((message) => Boolean(message.requestId))).toEqual([true, true]);
        });
    });

    test('a desktop that is full says so; it is not an offline computer, and the announce stops', async () => {
        const hostReceived: unknown[] = [];
        host.onMessage((_peerId, raw) => hostReceived.push(raw));
        phone.emitJoin('host');
        await Promise.resolve();
        phone.receiveFromPeer({ t: 'bye', reason: 'full' }, 'host');
        expect(remoteConnectionState()).toBe('full');
        const after = hostReceived.length;
        jest.advanceTimersByTime(HELLO_RETRY_MS * 3);
        await Promise.resolve();
        expect(hostReceived.length).toBe(after);
        // The wait running out does not overwrite it.
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS);
        expect(remoteConnectionState()).toBe('full');
    });

    test('a full bye fails a held invoke plainly instead of leaving it pending forever', async () => {
        const hostReceived: unknown[] = [];
        host.onMessage((_peerId, raw) => hostReceived.push(raw));
        phone.emitJoin('host');
        await Promise.resolve();
        // The invoke was created before the desktop answered: on the full bye it was never sent,
        // so it fails plainly instead of hanging forever.
        const pending = api.getSettings() as Promise<unknown>;
        phone.receiveFromPeer({ t: 'bye', reason: 'full' }, 'host');
        await expect(pending).rejects.toThrow('The connection to your computer dropped.');
        expect(remoteConnectionState()).toBe('full');
        const after = hostReceived.length;
        jest.advanceTimersByTime(HELLO_RETRY_MS * 3);
        await Promise.resolve();
        expect(hostReceived.length).toBe(after);
        // The wait running out does not overwrite it.
        jest.advanceTimersByTime(HOST_ANSWER_TIMEOUT_MS);
        expect(remoteConnectionState()).toBe('full');
    });

    test('a bye without a reason from a peer that is not the desktop changes nothing', () => {
        phone.emitJoin('host');
        phone.receiveFromPeer({ t: 'bye' }, 'fellow');
        expect(remoteConnectionState()).toBe('connecting');
    });

    test('a full bye from a peer that never joined changes nothing, and the announce keeps repeating', async () => {
        const hostReceived: unknown[] = [];
        host.onMessage((_peerId, raw) => hostReceived.push(raw));
        phone.emitJoin('host');
        await Promise.resolve();
        // Any peer in the room could send this; only a joined candidate (or the known desktop) counts.
        phone.receiveFromPeer({ t: 'bye', reason: 'full' }, 'stranger');
        expect(remoteConnectionState()).toBe('connecting');
        const after = hostReceived.length;
        jest.advanceTimersByTime(HELLO_RETRY_MS);
        await Promise.resolve();
        expect(hostReceived.length).toBeGreaterThan(after);
    });

    test('the log calls end in the phone: answered, never sent to the desktop', async () => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        phone.sent.length = 0;
        for (const method of ['logDebug', 'logWarning', 'logError', 'logApi']) {
            await expect(api[method]('line')).resolves.toEqual({ success: true });
        }
        expect(phone.sent).toHaveLength(0);
        for (const channel of ['log-debug', 'log-warning', 'log-error', 'log-api']) {
            expect(LOCAL_CHANNELS.has(channel)).toBe(true);
        }
    });
});

describe('installPeerBridge: the relay path, hello again and the page lifecycle', () => {
    let phone: TransportStub;
    const SDP_FAILURE = 'could not connect to peer abc after exchanging SDP; configure TURN servers';
    const helloTo = (target: string): number =>
        phone.sent.filter(({ message, target: to }) => (message as { t: string }).t === 'hello' && to === target)
            .length;

    beforeEach(() => {
        jest.useFakeTimers();
        setRemoteConnectionState('connecting');
        [, phone] = TransportStub.pair('host', 'phone');
    });

    afterEach(() => {
        jest.useRealTimers();
        setRemoteConnectionState('connecting');
        setRemoteHostPeerId(null);
        delete (globalThis as { __autovotePlatformKind?: string }).__autovotePlatformKind;
    });

    const install = (): void => {
        installPeerBridge(phone);
    };

    const connect = (): void => {
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
    };

    test('a desktop reached over the relays reads the relay path by the time it reads connected', () => {
        Object.assign(phone, { peerPath: (peerId: string) => (peerId === 'host' ? 'relay' : null) });
        install();
        const paths: string[] = [];
        phone.emitJoin('host');
        phone.receiveFromPeer(hostHello, 'host');
        paths.push(remoteHostPath());
        expect(remoteConnectionState()).toBe('connected');
        expect(paths).toEqual(['relay']);
    });

    test("the desktop moving to WebRTC in place changes the path and settles nothing; another peer's move changes nothing", async () => {
        Object.assign(phone, { peerPath: () => 'relay' });
        install();
        connect();
        expect(remoteHostPath()).toBe('relay');
        const api = (globalThis as { api?: Record<string, (...args: unknown[]) => unknown> }).api ?? {};
        const pending = api.getSettings() as Promise<unknown>;
        let settled = false;
        void pending.then(
            () => (settled = true),
            () => (settled = true),
        );
        phone.emitPathChange('someone-else', 'direct');
        expect(remoteHostPath()).toBe('relay');
        phone.emitPathChange('host', 'direct');
        expect(remoteHostPath()).toBe('direct');
        await Promise.resolve();
        expect(settled).toBe(false);
        expect(remoteConnectionState()).toBe('connected');
    });

    test('a transport that does not name paths is a direct one', () => {
        setRemoteHostPath('relay');
        install();
        connect();
        expect(remoteHostPath()).toBe('direct');
    });

    test('a connection failure reads try Wi-Fi where the relay fallback runs, and update-your-browser where it cannot', () => {
        Object.assign(phone, { relayAvailable: () => true });
        install();
        phone.emitJoinError(SDP_FAILURE, 'host');
        expect(remoteConnectionState()).toBe('network');
    });

    test('a connection failure with no relay fallback in this browser says the browser is too old', () => {
        Object.assign(phone, { relayAvailable: () => false });
        install();
        phone.emitJoinError(SDP_FAILURE, 'host');
        expect(remoteConnectionState()).toBe('old-browser');
        setRemoteConnectionState('connecting');
        phone.emitJoinError('incorrect room password when decrypting offer', 'host');
        expect(remoteConnectionState()).toBe('offline'); // only the connection failure is the browser's
    });

    test('a page that goes away for good leaves the transport; one kept for the back/forward cache does not', () => {
        install();
        firePage('pagehide', true);
        expect(phone.left).toBe(false);
        firePage('pagehide', false);
        expect(phone.left).toBe(true);
    });

    test('a page restored from the back/forward cache says hello to the desktop again', () => {
        install();
        firePage('pageshow', true); // before any desktop has answered: the hello repeat is already running
        expect(helloTo('host')).toBe(0);
        connect();
        const before = helloTo('host');
        firePage('pageshow', false); // an ordinary page show
        expect(helloTo('host')).toBe(before);
        firePage('pageshow', true);
        expect(helloTo('host')).toBe(before + 1);
    });
});
