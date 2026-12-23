/**
 * Web entry (shells/web/page.tsx) — at module load installs the fetch/SSE bridge,
 * mounts Login or App from whether the server holds a token, and re-mounts on
 * login-success / logout. Each test loads the module in an isolated registry
 * with its collaborators doMock'ed.
 */

import type { RendererGlobals } from '../../src/ts/core/types/capacitor';

const SRC = '../../src/ts';

const flush = async () => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe('Web entry', () => {
    let saved: boolean | undefined;

    beforeEach(() => {
        document.body.innerHTML = '<div id="root"></div>';
        saved = (globalThis as RendererGlobals).__capacitorBootstrap;
    });

    afterEach(() => {
        if (saved === undefined) delete (globalThis as RendererGlobals).__capacitorBootstrap;
        else (globalThis as RendererGlobals).__capacitorBootstrap = saved;
        document.body.innerHTML = '';
    });

    const load = (getSettings: () => Promise<unknown>) => {
        const m = {
            shell: {} as Record<string, () => void>,
            installWebBridge: jest.fn(),
            onShellEvent: jest.fn((event: string, cb: () => void) => {
                m.shell[event] = cb;
                return () => true;
            }),
            getSettings: jest.fn(getSettings),
            logRendererError: jest.fn(async (_message: string) => {}),
            // The sentinel the shell must hand to mountForToken for the App mount.
            noopHost: { marker: 'web-noop-background-host' },
            mountApp: jest.fn(),
            mountLogin: jest.fn(),
        };
        jest.isolateModules(() => {
            jest.doMock(`${SRC}/shells/web/bridge/web`, () => ({
                installWebBridge: m.installWebBridge,
                onShellEvent: m.onShellEvent,
            }));
            jest.doMock('@/api/ipc', () => ({ getSettings: m.getSettings, logRendererError: m.logRendererError }));
            jest.doMock('@/contexts/noopBackgroundHost', () => ({ noopBackgroundHost: m.noopHost }));
            jest.doMock('@/pages/App', () => ({ mountApp: m.mountApp }));
            jest.doMock('@/pages/Login', () => ({ mountLogin: m.mountLogin }));
            require('../../src/ts/shells/web/page');
        });
        return m;
    };

    test('installs the bridge, then mounts App for a stored token', async () => {
        const m = load(async () => ({ hasToken: true }));
        await flush();
        expect((globalThis as RendererGlobals).__capacitorBootstrap).toBe(true);
        expect(m.installWebBridge.mock.invocationCallOrder[0]).toBeLessThan(m.getSettings.mock.invocationCallOrder[0]);
        expect(m.getSettings).toHaveBeenCalledTimes(1);
        expect(m.mountApp).toHaveBeenCalledTimes(1);
        // The App mount carries the no-op background host (the web shell has none).
        expect(m.mountApp).toHaveBeenCalledWith(document.getElementById('root'), m.noopHost);
        expect(m.mountLogin).not.toHaveBeenCalled();
    });

    test('login-success and logout re-mount by the current token state', async () => {
        const m = load(async () => ({ hasToken: false }));
        await flush();
        expect(m.mountLogin).toHaveBeenCalledTimes(1);

        m.getSettings.mockResolvedValue({ hasToken: true });
        m.shell['login-success']();
        await flush();
        expect(m.mountApp).toHaveBeenCalledTimes(1);

        m.getSettings.mockResolvedValue({ hasToken: false });
        m.shell.logout();
        await flush();
        expect(m.mountLogin).toHaveBeenCalledTimes(2);
    });

    test('an unreachable server logs the failure and mounts Login', async () => {
        const m = load(async () => {
            throw new Error('fetch failed');
        });
        await flush();
        expect(m.logRendererError).toHaveBeenCalledWith('Web UI could not read the session state: fetch failed');
        expect(m.mountLogin).toHaveBeenCalledTimes(1);
        expect(m.mountLogin).toHaveBeenCalledWith(undefined);
    });

    test("a page opened without this run's access token mounts Login with that failure to show", async () => {
        const m = load(async () => {
            throw new Error('web-shell-token');
        });
        await flush();
        expect(m.mountLogin).toHaveBeenCalledTimes(1);
        expect(m.mountLogin).toHaveBeenCalledWith('web-shell-token');
    });
});
