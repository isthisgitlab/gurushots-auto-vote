import { createRemoteAutovoteController } from '../../src/ts/core/autovote/remote';
import { setRemoteConnectionState, setRemoteHostPeerId } from '../../src/ts/core/remote/connectionState';
import { TransportStub } from '../helpers/remoteTransport';

afterEach(() => {
    setRemoteConnectionState('connecting');
    setRemoteHostPeerId(null);
});

test('cancelling Start leaves the controller unchanged and sends nothing', async () => {
    const transport = Object.assign(new TransportStub('phone'), {
        approveRemoteCommand: jest.fn().mockResolvedValue(() => false),
    });
    const send = jest.spyOn(transport, 'send');
    setRemoteConnectionState('connected');
    setRemoteHostPeerId('host');
    const controller = createRemoteAutovoteController({ transport, getOnChallengesRefresh: () => undefined });
    await controller.start();
    expect(send).not.toHaveBeenCalled();
    expect(controller.getStartPending?.()).toBe(false);
    expect(controller.getState().error).toBeNull();
    controller.dispose();
});

test('a Stop overtakes a Start awaiting approval', async () => {
    const decision = Promise.withResolvers<() => boolean>();
    const transport = Object.assign(new TransportStub('phone'), { approveRemoteCommand: () => decision.promise });
    const send = jest.spyOn(transport, 'send');
    setRemoteConnectionState('connected');
    setRemoteHostPeerId('host');
    const controller = createRemoteAutovoteController({ transport, getOnChallengesRefresh: () => undefined });
    const start = controller.start();
    await controller.stop();
    decision.resolve(() => true);
    await start;
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toEqual(expect.objectContaining({ command: 'stop' }));
    controller.dispose();
});

test('a Stop queued as approval settles cannot be followed by the approved Start', async () => {
    const decision = Promise.withResolvers<() => boolean>();
    const transport = Object.assign(new TransportStub('phone'), { approveRemoteCommand: () => decision.promise });
    setRemoteConnectionState('connected');
    setRemoteHostPeerId('host');
    const controller = createRemoteAutovoteController({ transport, getOnChallengesRefresh: () => undefined });
    const start = controller.start();
    const stop = decision.promise.then(() => controller.stop());
    decision.resolve(() => true);
    await Promise.all([start, stop]);
    const commands = transport.sent.map(({ message }) => (message as { command: string }).command);
    expect([['start', 'stop'], ['stop']]).toContainEqual(commands);
    controller.dispose();
});

test('a reconnect queued as approval settles prevents a stale Start', async () => {
    const decision = Promise.withResolvers<void>();
    let generation = 0;
    const transport = Object.assign(new TransportStub('phone'), {
        approveRemoteCommand: async () => {
            const before = generation;
            await decision.promise;
            return () => generation === before;
        },
    });
    setRemoteConnectionState('connected');
    setRemoteHostPeerId('host');
    const controller = createRemoteAutovoteController({ transport, getOnChallengesRefresh: () => undefined });
    const start = controller.start();
    const reconnect = decision.promise.then(() => {
        setRemoteConnectionState('offline');
        generation++;
        setRemoteConnectionState('connected');
    });
    decision.resolve();
    await Promise.all([start, reconnect]);
    expect(transport.sent).toHaveLength(0);
    controller.dispose();
});

test('a lost Start acknowledgment clears the pending control without replay', async () => {
    const transport = Object.assign(new TransportStub('phone'), { approveRemoteCommand: async () => () => true });
    const send = jest.spyOn(transport, 'send');
    setRemoteConnectionState('connected');
    setRemoteHostPeerId('host');
    const controller = createRemoteAutovoteController({ transport, getOnChallengesRefresh: () => undefined });
    await controller.start();
    expect(controller.getStartPending?.()).toBe(true);
    setRemoteConnectionState('connecting');
    expect(controller.getStartPending?.()).toBe(false);
    expect(controller.getState().error).toBeTruthy();
    setRemoteConnectionState('connected');
    expect(send).toHaveBeenCalledTimes(1);
    controller.dispose();
});

test('a failed Start send reports an unclear result and releases Start', async () => {
    const transport = Object.assign(new TransportStub('phone'), { approveRemoteCommand: async () => () => true });
    transport.failNextSendOnce();
    setRemoteConnectionState('connected');
    setRemoteHostPeerId('host');
    const controller = createRemoteAutovoteController({ transport, getOnChallengesRefresh: () => undefined });
    await controller.start();
    expect(controller.getStartPending?.()).toBe(false);
    expect(controller.getState().error).toContain('unknown');
    controller.dispose();
});

test('a disconnect without a pending Start does not report an unclear result', () => {
    const transport = Object.assign(new TransportStub('phone'), { approveRemoteCommand: async () => () => true });
    setRemoteConnectionState('connected');
    const controller = createRemoteAutovoteController({ transport, getOnChallengesRefresh: () => undefined });
    setRemoteConnectionState('connecting');
    expect(controller.getState().error).toBeNull();
    controller.dispose();
});
