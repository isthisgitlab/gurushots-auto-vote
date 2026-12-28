import { act, fireEvent, render, screen } from '@testing-library/preact';
import { BookmarkletControl, mountBookmarkletControl } from '../../src/ts/shells/remote/bookmarkletControl';
import { createTrysteroTransport } from '../../src/ts/core/remote/trystero';
import { installStandalonePeerBridge } from '../../src/ts/shells/remote/bridge/peer';
import { setRemoteConnectionState, setRemoteHostPeerId } from '../../src/ts/core/remote/connectionState';
import { initialState } from '../../src/ts/core/autovote/state';
import { TransportStub } from '../helpers/remoteTransport';

jest.mock('../../src/ts/react/pages/App', () => ({
    __esModule: true,
    default: ({
        remoteTransport,
    }: {
        remoteTransport: {
            send: (message: object) => Promise<void>;
            approveRemoteCommand: () => Promise<() => boolean>;
        };
    }) => (
        <div>
            Remote app
            <button
                onClick={() => {
                    void remoteTransport
                        .approveRemoteCommand()
                        .then((approved) => {
                            if (approved())
                                return remoteTransport.send({
                                    t: 'autovote-command',
                                    command: 'start',
                                    requestId: 'one',
                                });
                            return undefined;
                        })
                        .catch(() => undefined);
                }}
            >
                Start test
            </button>
        </div>
    ),
}));
jest.mock('../../src/ts/core/remote/trystero', () => ({ __esModule: true, createTrysteroTransport: jest.fn() }));
jest.mock('../../src/ts/shells/remote/bridge/peer', () => ({
    __esModule: true,
    installStandalonePeerBridge: jest.fn(),
}));

const create = jest.mocked(createTrysteroTransport);
const install = jest.mocked(installStandalonePeerBridge);
const link = `https://example.test/remote/v3/#k=${'a'.repeat(43)}`;

beforeEach(() => {
    create.mockReset();
    install.mockReset();
});

test.each(['lv', 'en'])('sets document language to %s before mounting', (language) => {
    const original = Object.getOwnPropertyDescriptor(navigator, 'language');
    Object.defineProperty(navigator, 'language', { configurable: true, value: language });
    try {
        mountBookmarkletControl();
        expect(document.documentElement.lang).toBe(language);
    } finally {
        if (original) Object.defineProperty(navigator, 'language', original);
        else Reflect.deleteProperty(navigator, 'language');
        document.documentElement.lang = '';
    }
});

test('requires a pasted link and forgets an active session', async () => {
    const transport = new TransportStub('phone');
    const close = jest.fn();
    create.mockResolvedValue(transport);
    install.mockReturnValue(close);
    render(<BookmarkletControl />);
    expect(create).not.toHaveBeenCalled();
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    expect(create).toHaveBeenCalledWith({ key: 'a'.repeat(43), role: 'phone', signal: expect.any(AbortSignal) });
    fireEvent.click(screen.getByText('bookmarkletControl.forget'));
    expect(close).toHaveBeenCalledTimes(1);
    expect((screen.getByLabelText('bookmarkletControl.label') as HTMLInputElement).value).toBe('');
});

test('forget during setup leaves a late transport without installing the bridge', async () => {
    const deferred = Promise.withResolvers<TransportStub>();
    const transport = new TransportStub('phone');
    create.mockReturnValue(deferred.promise);
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    fireEvent.click(screen.getByText('bookmarkletControl.forget'));
    await act(async () => {
        deferred.resolve(transport);
        await deferred.promise;
    });
    expect(transport.left).toBe(true);
    expect(install).not.toHaveBeenCalled();
});

test('a late cleanup failure cannot close a new pairing', async () => {
    const deferred = Promise.withResolvers<TransportStub>();
    const late = new TransportStub('late');
    const current = new TransportStub('current');
    const close = jest.fn();
    jest.spyOn(late, 'leave').mockRejectedValue(new Error('Already closed'));
    create.mockReturnValueOnce(deferred.promise).mockResolvedValueOnce(current);
    install.mockReturnValue(close);
    render(<BookmarkletControl />);
    const open = () => {
        fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
        fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    };
    open();
    fireEvent.click(screen.getByText('bookmarkletControl.forget'));
    open();
    await screen.findByText('Remote app');
    await act(async () => {
        deferred.resolve(late);
        await deferred.promise;
    });
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByText('Remote app')).toBeDefined();
});

test.each(['pagehide', 'pageshow'])('%s ends the session and requires pairing again', async (event) => {
    const transport = new TransportStub('phone');
    const close = jest.fn();
    create.mockResolvedValue(transport);
    install.mockReturnValue(close);
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    act(() => {
        window.dispatchEvent(Object.assign(new Event(event), { persisted: true }));
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('bookmarkletControl.label')).toBeDefined();
});

test('rejects invalid pairing links and cleans up a failed bridge setup', async () => {
    const transport = new TransportStub('phone');
    jest.spyOn(transport, 'leave').mockRejectedValue(new Error('close failed'));
    install.mockImplementation(() => {
        throw new Error('Bridge setup failed');
    });
    create.mockResolvedValue(transport);
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: 'bad link' } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    expect(screen.getByRole('alert').textContent).toBe('bookmarkletControl.invalid');
    expect(create).not.toHaveBeenCalled();
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    expect((await screen.findByRole('alert')).textContent).toBe('bookmarkletControl.failed');
    expect(transport.leave).toHaveBeenCalledTimes(1);
});

test('reports a transport setup failure before the bridge exists', async () => {
    create.mockRejectedValue(new Error('setup failed'));
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    expect((await screen.findByRole('alert')).textContent).toBe('bookmarkletControl.failed');
    expect(install).not.toHaveBeenCalled();
});

test('confirms Start and every forwarded non-read invoke', async () => {
    const transport = new TransportStub('phone');
    const send = jest.spyOn(transport, 'send');
    create.mockResolvedValue(transport);
    install.mockReturnValue(jest.fn());
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');

    act(() => setRemoteConnectionState('connected'));
    fireEvent.click(screen.getByText('Start test'));
    fireEvent.click(await screen.findByText('bookmarkletControl.cancel'));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Start test'));
    fireEvent.click(await screen.findByText('bookmarkletControl.approve'));
    await act(async () => {
        await Promise.resolve();
    });
    expect(send).toHaveBeenCalledTimes(1);

    const confirmInvoke = install.mock.calls[0][1]?.confirm;
    if (!confirmInvoke) throw new Error('Missing confirmation');
    expect((await confirmInvoke('get-settings'))()).toBe(true);
    let approved: Promise<() => boolean> | undefined;
    act(() => {
        approved = confirmInvoke('set-setting');
    });
    fireEvent.click(await screen.findByText('bookmarkletControl.cancel'));
    expect((await approved)?.()).toBe(false);
    for (const channel of [
        'run-voting-cycle-for-challenge',
        'vote-all-challenges-manual',
        'submit-picked-photos',
        'apply-boost-to-entry',
    ]) {
        let response: Promise<() => boolean> | undefined;
        act(() => {
            response = confirmInvoke(channel);
        });
        fireEvent.click(await screen.findByText('bookmarkletControl.approve'));
        expect((await response)?.()).toBe(true);
    }
});

test('disconnect cancels an open approval even if the desktop reconnects', async () => {
    const transport = new TransportStub('phone');
    const send = jest.spyOn(transport, 'send');
    create.mockResolvedValue(transport);
    install.mockReturnValue(jest.fn());
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    act(() => setRemoteConnectionState('connected'));
    fireEvent.click(screen.getByText('Start test'));
    await screen.findByText('bookmarkletControl.approve');
    act(() => {
        setRemoteConnectionState('offline');
        setRemoteConnectionState('connected');
    });
    await act(async () => {
        await Promise.resolve();
    });
    expect(screen.queryByText('bookmarkletControl.approve')).toBeNull();
    expect(send).not.toHaveBeenCalled();
});

test('a second confirmation is rejected while the first is open', async () => {
    create.mockResolvedValue(new TransportStub('phone'));
    install.mockReturnValue(jest.fn());
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    act(() => setRemoteConnectionState('connected'));
    const invokes = install.mock.calls[0][1];
    let first: Promise<() => boolean> | undefined;
    act(() => {
        first = invokes.confirm('set-setting');
    });
    expect((await invokes.confirm('set-setting'))()).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect((await first)?.()).toBe(false);
});

test('a confirmed invoke loses permission after a disconnect and reconnect', async () => {
    create.mockResolvedValue(new TransportStub('phone'));
    install.mockReturnValue(jest.fn());
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    act(() => setRemoteConnectionState('connected'));
    let pending: Promise<() => boolean> | undefined;
    act(() => {
        pending = install.mock.calls[0][1].confirm('set-setting');
    });
    fireEvent.click(await screen.findByText('bookmarkletControl.approve'));
    const permitted = await pending;
    expect(permitted?.()).toBe(true);
    act(() => {
        setRemoteConnectionState('offline');
        setRemoteConnectionState('connected');
    });
    expect(permitted?.()).toBe(false);
});

test('a normal pageshow preserves an active session', async () => {
    create.mockResolvedValue(new TransportStub('phone'));
    const close = jest.fn();
    install.mockReturnValue(close);
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    act(() => {
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
    });
    expect(close).not.toHaveBeenCalled();
});

test('only the current request settles its announcement and failures are shown', async () => {
    const transport = new TransportStub('phone');
    create.mockResolvedValue(transport);
    install.mockReturnValue(jest.fn());
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    setRemoteHostPeerId('host');
    act(() => setRemoteConnectionState('connected'));
    const invokes = install.mock.calls[0][1];
    let first = 0;
    let second = 0;
    act(() => {
        first = invokes.started('set-setting');
        second = invokes.started('set-setting');
    });
    act(() => invokes.settled('set-setting', first, { success: true }));
    expect(screen.getByText('bookmarkletControl.pending')).toBeDefined();
    act(() => invokes.settled('set-setting', second, { success: false, error: 'failed' }));
    expect(screen.getByText('failed')).toBeDefined();
    act(() => {
        const token = invokes.started('set-setting');
        invokes.settled('set-setting', token, false);
    });
    expect(screen.getByText('errors.actionFailed')).toBeDefined();
    act(() => {
        const token = invokes.started('set-setting');
        invokes.settled('set-setting', token, true);
    });
    expect(screen.getByText('bookmarkletControl.acknowledged')).toBeDefined();
    act(() => {
        const token = invokes.started('get-settings');
        invokes.settled('get-settings', token, {});
    });
    fireEvent.click(screen.getByText('Start test'));
    fireEvent.click(await screen.findByText('bookmarkletControl.approve'));
    await act(async () => {
        await Promise.resolve();
    });
    const state = { t: 'autovote-state', hostRun: 'run', n: 1, state: initialState };
    act(() =>
        transport.receiveFromPeer({ ...state, ack: { requestId: 'old', command: 'start', outcome: 'ran' } }, 'host'),
    );
    expect(screen.getByText('bookmarkletControl.pending')).toBeDefined();
    act(() =>
        transport.receiveFromPeer({ ...state, ack: { requestId: 'one', command: 'start', outcome: 'failed' } }, 'host'),
    );
    expect(screen.getByText('errors.actionFailed')).toBeDefined();
    setRemoteHostPeerId(null);
});

test('a disconnected pending command reports an unclear result', async () => {
    const transport = new TransportStub('phone');
    create.mockResolvedValue(transport);
    install.mockReturnValue(jest.fn());
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    act(() => setRemoteConnectionState('connected'));
    fireEvent.click(screen.getByText('Start test'));
    fireEvent.click(await screen.findByText('bookmarkletControl.approve'));
    await act(async () => {
        await Promise.resolve();
    });
    act(() => setRemoteConnectionState('connecting'));
    expect(screen.getByText('errors.remoteSpendUnclear')).toBeDefined();
});

test('a failed command send reports an unclear result', async () => {
    const transport = new TransportStub('phone');
    transport.failNextSendOnce();
    create.mockResolvedValue(transport);
    install.mockReturnValue(jest.fn());
    render(<BookmarkletControl />);
    fireEvent.input(screen.getByLabelText('bookmarkletControl.label'), { target: { value: link } });
    fireEvent.click(screen.getByText('bookmarkletControl.pair'));
    await screen.findByText('Remote app');
    act(() => setRemoteConnectionState('connected'));
    fireEvent.click(screen.getByText('Start test'));
    fireEvent.click(await screen.findByText('bookmarkletControl.approve'));
    expect(await screen.findByText('errors.remoteSpendUnclear')).toBeDefined();
});

test('mounts the pairing screen when the root element exists', () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    try {
        act(() => mountBookmarkletControl());
        expect(root.querySelector('#pairing-link')).not.toBeNull();
    } finally {
        act(() => {
            window.dispatchEvent(new Event('pagehide'));
        });
        root.remove();
    }
});
