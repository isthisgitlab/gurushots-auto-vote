import { createBookmarkletSettingsHandlers } from '../../src/ts/shells/bookmarklet/bridge/settings';
import { createBookmarkletBridge } from '../../src/ts/shells/bookmarklet/bridge/renderer';

import type { WithAccountLease } from '../../src/ts/shells/bookmarklet/bridge/settings';

describe('bookmarklet settings registry', () => {
    it('holds the lease for initialization, reads, and writes', async () => {
        let held = false;
        const withLease: WithAccountLease = async (run) => {
            held = true;
            try {
                return await run();
            } finally {
                held = false;
            }
        };
        const initialize = jest.fn(async () => {
            expect(held).toBe(true);
        });
        const read = jest.fn(() => {
            expect(held).toBe(true);
            return null;
        });
        const write = jest.fn((_event: unknown, key: string, value: boolean) => {
            expect(held).toBe(true);
            return key === 'theme' && value;
        });
        const bridge = createBookmarkletBridge(
            await createBookmarkletSettingsHandlers(
                {
                    'get-settings': read,
                    'set-setting': write,
                },
                withLease,
                initialize,
            ),
        );
        expect(initialize).toHaveBeenCalledTimes(1);
        await expect(bridge.api.getSettings()).resolves.toBeNull();
        await expect(bridge.api.setSetting('theme', true)).resolves.toBe(true);
        expect(write).toHaveBeenCalledWith(null, 'theme', true);
        expect(held).toBe(false);
    });

    it('refuses initialization or calls when ownership is unavailable', async () => {
        let available = false;
        const withLease: WithAccountLease = async (run) => (available ? run() : null);
        const initialize = jest.fn(async () => {});
        await expect(createBookmarkletSettingsHandlers({}, withLease, initialize)).rejects.toThrow(
            'Account lease unavailable',
        );
        expect(initialize).not.toHaveBeenCalled();
        available = true;
        const read = jest.fn(() => ({}));
        const handlers = await createBookmarkletSettingsHandlers({ 'get-settings': read }, withLease, initialize);
        available = false;
        await expect(createBookmarkletBridge(handlers).api.getSettings()).rejects.toThrow('Account lease unavailable');
        expect(read).not.toHaveBeenCalled();
    });

    it('does not register lifecycle, wipe, or other supplied handlers', async () => {
        const shared = { 'get-settings': () => ({}), 'wipe-local-data': jest.fn(), 'refresh-api': jest.fn() };
        const handlers = await createBookmarkletSettingsHandlers(
            shared,
            async (run) => run(),
            async () => {},
        );
        expect(Object.keys(handlers)).toEqual(['get-settings']);
        const bridge = createBookmarkletBridge(handlers);
        await expect(bridge.api.wipeLocalData()).rejects.toThrow('Unsupported bridge channel');
        expect(shared['wipe-local-data']).not.toHaveBeenCalled();
    });

    it('preserves handler failures', async () => {
        const handlers = await createBookmarkletSettingsHandlers(
            {
                'get-settings': () => {
                    throw new Error('failed');
                },
            },
            async (run) => run(),
            async () => {},
        );
        await expect(createBookmarkletBridge(handlers).api.getSettings()).rejects.toThrow('failed');
    });
});
