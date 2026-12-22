import { createAnnouncements } from '../../src/ts/shells/remote/announcements';
import { setRemoteHostPeerId } from '../../src/ts/core/remote/connectionState';
import { initialState } from '../../src/ts/core/autovote/state';
import { TransportStub } from '../helpers/remoteTransport';

afterEach(() => setRemoteHostPeerId(null));

test('only the matching desktop acknowledgment changes the current announcement', async () => {
    const raw = new TransportStub('phone');
    const show = jest.fn();
    const announcements = createAnnouncements(raw, () => true, show);
    setRemoteHostPeerId('host');
    await announcements.send({ t: 'autovote-command', command: 'start', requestId: 'new' });
    const state = { t: 'autovote-state', hostRun: 'run', n: 1, state: initialState };
    const ack = { requestId: 'new', command: 'start', outcome: 'ran' };
    announcements.receive('other', { ...state, ack });
    announcements.receive('host', { ...state, ack: { ...ack, requestId: 'old' } });
    expect(show).toHaveBeenCalledTimes(1);
    announcements.receive('host', { ...state, ack });
    expect(show).toHaveBeenCalledTimes(2);
});

test('a stale session rejects a command and passes other sends through', async () => {
    const raw = new TransportStub('phone');
    const announcements = createAnnouncements(raw, () => false, jest.fn());
    await expect(announcements.send({ t: 'autovote-command', command: 'start', requestId: 'x' })).rejects.toThrow();
    await expect(announcements.send({ t: 'hello' })).resolves.toBeUndefined();
    expect(raw.sent).toHaveLength(1);
    raw.failNextSendOnce();
    await expect(announcements.send({ t: 'hello' })).rejects.toThrow();
});

test('an older failed send cannot overwrite a newer announcement', async () => {
    const raw = new TransportStub('phone');
    const deferred = Promise.withResolvers<void>();
    jest.spyOn(raw, 'send').mockReturnValueOnce(deferred.promise).mockResolvedValueOnce(undefined);
    const show = jest.fn();
    const announcements = createAnnouncements(raw, () => true, show);
    const older = announcements.send({ t: 'autovote-command', command: 'start', requestId: 'old' });
    await announcements.send({ t: 'autovote-command', command: 'stop', requestId: 'new' });
    deferred.reject(new Error('lost'));
    await expect(older).rejects.toThrow('lost');
    expect(show).toHaveBeenCalledTimes(2);
});
