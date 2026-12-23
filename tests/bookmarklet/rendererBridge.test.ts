import { createBookmarkletBridge } from '../../src/ts/shells/bookmarklet/bridge/renderer';

describe('bookmarklet renderer bridge', () => {
    it('calls only registered handlers and preserves arguments and results', async () => {
        const handler = jest.fn((_event: unknown, key: string) => ({ key }));
        const bridge = createBookmarkletBridge({ 'get-setting': handler });
        await expect(bridge.api.getSetting('language')).resolves.toEqual({ key: 'language' });
        expect(handler).toHaveBeenCalledWith(null, 'language');
        await expect(bridge.api.getSettings()).rejects.toThrow('Unsupported bridge channel');
        expect((globalThis as typeof globalThis & { api?: object }).api).toBeUndefined();
    });

    it('sends window events and resolves aliases through their registered channels', async () => {
        const apply = jest.fn(() => ({ success: true }));
        const login = jest.fn();
        const bridge = createBookmarkletBridge({ 'apply-turbo-to-entry': apply, 'login-success': login });
        await expect(bridge.api.applyTurbo('challenge', 'photo')).resolves.toEqual({ success: true });
        await expect(bridge.api.login()).resolves.toBeUndefined();
        expect(apply).toHaveBeenCalledWith(null, 'challenge', 'photo');
        expect(login).toHaveBeenCalledWith(null);
    });

    it('routes events and stops subscriptions and calls on disposal', async () => {
        const bridge = createBookmarkletBridge({ 'get-settings': () => ({}) });
        const listener = jest.fn();
        const unsubscribe = bridge.api.onSettingsChanged(listener);
        bridge.emit('settings-changed', { key: 'theme' });
        expect(listener).toHaveBeenCalledTimes(1);
        unsubscribe();
        bridge.emit('settings-changed');
        expect(listener).toHaveBeenCalledTimes(1);
        bridge.api.onSettingsChanged(listener);
        bridge.dispose();
        bridge.api.onSettingsChanged(listener)();
        bridge.emit('settings-changed');
        expect(listener).toHaveBeenCalledTimes(1);
        await expect(bridge.api.getSettings()).rejects.toThrow('Bridge is disposed');
    });
});
