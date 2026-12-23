/** @jest-environment @happy-dom/jest-environment */
import {
    bootStandalone,
    formatLimits,
    loaderBase,
    openPanel,
    openStandalonePanel,
} from '../../src/ts/shells/bookmarklet/loader';
import { isDevMessage } from '../../src/ts/shells/bookmarklet/messages';
import type { StandaloneStatus } from '../../src/ts/shells/bookmarklet/messages';
import { startPanel } from '../../src/ts/shells/bookmarklet/panel';
import type { mountBookmarkletApp } from '../../src/ts/shells/bookmarklet/appPanel';
import type { ActiveLimits } from '../../src/ts/shells/bookmarklet/run/limits';

const devBoot = (...args: Parameters<typeof bootStandalone>): Promise<void> => {
    const key = '__BOOKMARKLET_DEV_CAPABILITY__';
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: 'secret' });
    try {
        let boot = bootStandalone;
        jest.isolateModules(() => {
            boot = (
                require('../../src/ts/shells/bookmarklet/loader') as typeof import('../../src/ts/shells/bookmarklet/loader')
            ).bootStandalone;
        });
        return boot(...args);
    } finally {
        if (original) Object.defineProperty(globalThis, key, original);
        else Reflect.deleteProperty(globalThis, key);
    }
};

describe('bookmarklet presentation', () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    it('accepts only versioned production loader URLs', () => {
        expect(loaderBase('https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1.2.3/loader.js')?.href).toBe(
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1.2.3/',
        );
        for (const url of [
            'https://other.example/gurushots-auto-vote/bookmarklet/1/loader.js',
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/loader.js',
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js?x=1',
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js#x',
            'https://user@isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js',
            'https://:password@isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js',
            'invalid',
        ])
            expect(loaderBase(url)).toBeNull();
    });

    it('accepts only the exact development loader URL', () => {
        const origin = 'http://127.0.0.1:12345';
        expect(loaderBase(`${origin}/loader.js`, origin)?.href).toBe(`${origin}/`);
        for (const suffix of ['/loader.js?x=1', '/loader.js#x', '/other.js'])
            expect(loaderBase(`${origin}${suffix}`, origin)).toBeNull();
        expect(loaderBase(`${origin}/loader.js`)).toBeNull();
    });

    it('validates development message shapes', () => {
        expect(isDevMessage({ type: 'ready', capability: 'secret' }, 'secret')).toBe(true);
        expect(isDevMessage({ type: 'stop', capability: 'secret' }, 'secret')).toBe(true);
        for (const value of [
            null,
            'ready',
            {},
            { type: 'ready' },
            { type: 'ready', capability: 'wrong' },
            { capability: 'secret' },
            { type: 'ready', capability: 'secret', extra: 1 },
            { type: 'unexpected', capability: 'secret' },
        ])
            expect(isDevMessage(value, 'secret')).toBe(false);
    });

    it('reads compiled development constants when they are defined', () => {
        const originKey = '__BOOKMARKLET_DEV_ORIGIN__';
        const capabilityKey = '__BOOKMARKLET_DEV_CAPABILITY__';
        const originDescriptor = Object.getOwnPropertyDescriptor(globalThis, originKey);
        const capabilityDescriptor = Object.getOwnPropertyDescriptor(globalThis, capabilityKey);
        Object.defineProperty(globalThis, originKey, { configurable: true, value: 'http://127.0.0.1:12345' });
        Object.defineProperty(globalThis, capabilityKey, { configurable: true, value: 'secret' });
        try {
            jest.isolateModules(() => {
                const loader =
                    require('../../src/ts/shells/bookmarklet/loader') as typeof import('../../src/ts/shells/bookmarklet/loader');
                require('../../src/ts/shells/bookmarklet/panel');
                expect(loader.loaderBase('http://127.0.0.1:12345/loader.js')?.origin).toBe('http://127.0.0.1:12345');
            });
        } finally {
            if (originDescriptor) Object.defineProperty(globalThis, originKey, originDescriptor);
            else Reflect.deleteProperty(globalThis, originKey);
            if (capabilityDescriptor) Object.defineProperty(globalThis, capabilityKey, capabilityDescriptor);
            else Reflect.deleteProperty(globalThis, capabilityKey);
        }
    });

    it('does not cancel a pending release boot', async () => {
        const key = Symbol.for('gurushots-auto-vote.bookmarklet');
        const cancel = jest.fn();
        Reflect.set(window, key, cancel);
        try {
            await devBoot(window, document, new URL('http://127.0.0.1:12345/'), window.location.origin);
            expect(cancel).not.toHaveBeenCalled();
        } finally {
            Reflect.deleteProperty(window, key);
        }
    });

    it('authenticates the development panel and rejects a replacement', () => {
        const base = new URL('http://127.0.0.1:12345/');
        const command = jest.fn();
        let publish: (status: StandaloneStatus) => void = () => {};
        const controls = {
            status: () => 'idle' as const,
            limits: () => 'limits',
            command,
            requestClose: () => true,
            subscribe: (update: (status: StandaloneStatus) => void) => {
                publish = update;
                return () => {};
            },
        };
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        openStandalonePanel({
            win: window,
            doc: document,
            base,
            hostOrigin: window.location.origin,
            controls,
            capability: 'secret',
        });
        const frame = document.querySelector('iframe')!;
        const postMessage = jest.fn();
        const frameWindow = { postMessage } as Pick<Window, 'postMessage'> as Window;
        Object.defineProperty(frame, 'contentWindow', { value: frameWindow });
        const send = (data: object, origin = base.origin, source = frameWindow) =>
            window.dispatchEvent(new MessageEvent('message', { origin, source, data }));
        frame.dispatchEvent(new Event('load'));
        expect(postMessage).toHaveBeenLastCalledWith({ type: 'probe' }, base.origin);
        publish('running');
        send({ type: 'stop', capability: 'secret' });
        send({ type: 'ready', capability: 'wrong' });
        send({ type: 'ready', capability: 'secret' }, 'http://wrong.example');
        expect(command).not.toHaveBeenCalled();
        expect(postMessage).toHaveBeenCalledTimes(1);
        send({ type: 'ready', capability: 'secret' });
        expect(postMessage).toHaveBeenLastCalledWith({ type: 'init', status: 'idle' }, base.origin);
        send({ type: 'stop', capability: 'secret' });
        expect(command).toHaveBeenCalledWith('stop');
        command.mockClear();
        frame.dispatchEvent(new Event('load'));
        send({ type: 'stop', capability: 'secret' });
        send({ type: 'stop' });
        expect(command).not.toHaveBeenCalled();
        frame.dispatchEvent(new Event('bookmarklet-close'));
        consoleError.mockRestore();
    });

    it('refuses a development launch while a release frame exists', async () => {
        const frame = document.createElement('iframe');
        frame.id = 'gurushots-auto-vote-bookmarklet';
        const close = jest.fn();
        frame.addEventListener('bookmarklet-close', close);
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        document.body.append(frame);
        await devBoot(window, document, new URL('http://127.0.0.1:12345/'), window.location.origin);
        consoleError.mockRestore();
        expect(close).not.toHaveBeenCalled();
        expect(document.querySelectorAll('iframe')).toHaveLength(1);
    });

    it('does not open a panel on another origin or inside a frame', () => {
        const base = new URL('https://pages.example/bookmarklet/');
        openPanel(window, document, base, 'https://wrong.example');
        expect(document.querySelector('iframe')).toBeNull();
        const original = Object.getOwnPropertyDescriptor(window, 'top');
        Object.defineProperty(window, 'top', { configurable: true, value: {} });
        try {
            openPanel(window, document, base, window.location.origin);
            expect(document.querySelector('iframe')).toBeNull();
        } finally {
            if (original) Object.defineProperty(window, 'top', original);
            else Reflect.deleteProperty(window, 'top');
        }
    });

    it('shows localized limits and explains zero targets', () => {
        const limits = {
            exposure: [50],
            target: [0, 80],
            finalExposure: [60],
            finalTarget: [0],
            finalWindow: [true, false],
            finalWindowDuration: [3600],
            lastMinuteThreshold: [10],
            voteOnlyInLastMinute: [false, true],
            voteBeforeFinalWindow: [false, true],
            voteBeforeFinalWindowLeadMin: [15],
        };
        expect(formatLimits(limits, 'en')).toContain('A target of 0 uses its trigger.');
        expect(formatLimits(limits, 'en')).toContain('Final window enabled: Yes, No');
        expect(formatLimits(limits, 'lv')).toContain('Ja mērķis ir 0, izmanto tā slieksni.');
        expect(formatLimits(limits, 'lv')).toContain('Beigu periods ieslēgts: Jā, Nē');
    });

    it('fails closed without a runtime while retaining the control window', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        await bootStandalone(window, document, base, 'https://wrong.example');
        expect(document.querySelector('iframe')).toBeNull();
        await bootStandalone(window, document, base, window.location.origin);
        const frame = document.querySelector('iframe')!;
        const postMessage = jest.fn();
        const frameWindow = { postMessage } as Pick<Window, 'postMessage'> as Window;
        Object.defineProperty(frame, 'contentWindow', { value: frameWindow });
        frame.dispatchEvent(new Event('load'));
        expect(postMessage).toHaveBeenCalledWith({ type: 'init', status: 'unavailable' }, base.origin);
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'start' } }),
        );
        expect(postMessage).toHaveBeenCalledTimes(1);
        frame.dispatchEvent(new Event('bookmarklet-close'));
        consoleError.mockRestore();
    });

    it('blocks handoff when a pending marker exists or storage is inaccessible', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        const original = Object.getOwnPropertyDescriptor(window, 'localStorage');
        try {
            window.localStorage.setItem('gurushots-bookmarklet:pending:opaque', 'pending');
            for (const inaccessible of [false, true]) {
                if (inaccessible)
                    Object.defineProperty(window, 'localStorage', {
                        configurable: true,
                        get: () => {
                            throw new Error('blocked');
                        },
                    });
                await bootStandalone(window, document, base, window.location.origin);
                const frame = document.querySelector('iframe')!;
                const postMessage = jest.fn();
                const frameWindow = { postMessage } as Pick<Window, 'postMessage'> as Window;
                Object.defineProperty(frame, 'contentWindow', { value: frameWindow });
                frame.dispatchEvent(new Event('load'));
                expect(postMessage).toHaveBeenCalledWith({ type: 'init', status: 'pending-unavailable' }, base.origin);
                window.dispatchEvent(
                    new MessageEvent('message', {
                        origin: base.origin,
                        source: frameWindow,
                        data: { type: 'reconcile' },
                    }),
                );
                expect(postMessage).toHaveBeenCalledTimes(1);
                frame.dispatchEvent(new Event('bookmarklet-close'));
            }
        } finally {
            if (original) Object.defineProperty(window, 'localStorage', original);
            else Reflect.deleteProperty(window, 'localStorage');
            window.localStorage.removeItem('gurushots-bookmarklet:pending:opaque');
            consoleError.mockRestore();
        }
    });

    it('cancels a pending boot on repeat launch without constructing a second runtime', async () => {
        jest.resetModules();
        const base = new URL('https://pages.example/bookmarklet/');
        let finish: (value: null) => void = () => {};
        const create = jest.fn(
            () =>
                new Promise<null>((resolve) => {
                    finish = resolve;
                }),
        );
        jest.doMock('../../src/ts/shells/bookmarklet/run/runtime', () => ({ createStandaloneRuntime: create }));
        Object.defineProperty(window, 'angular', { configurable: true, value: { element: () => ({}) } });
        try {
            const pending = bootStandalone(window, document, base, window.location.origin);
            await bootStandalone(window, document, base, window.location.origin);
            expect(create).toHaveBeenCalledTimes(1);
            finish(null);
            await pending;
            expect(document.querySelector('iframe')).toBeNull();
        } finally {
            Reflect.deleteProperty(window, 'angular');
            jest.dontMock('../../src/ts/shells/bookmarklet/run/runtime');
        }
    });

    it('disposes a runtime that finishes after boot was cancelled', async () => {
        jest.resetModules();
        const base = new URL('https://pages.example/bookmarklet/');
        const dispose = jest.fn().mockResolvedValue(undefined);
        let finish: (value: { controller: { dispose: typeof dispose } }) => void = () => {};
        const create = jest.fn(
            () =>
                new Promise<{ controller: { dispose: typeof dispose } }>((resolve) => {
                    finish = resolve;
                }),
        );
        jest.doMock('../../src/ts/shells/bookmarklet/run/runtime', () => ({ createStandaloneRuntime: create }));
        Object.defineProperty(window, 'angular', { configurable: true, value: { element: () => ({}) } });
        try {
            const pending = bootStandalone(window, document, base, window.location.origin);
            await bootStandalone(window, document, base, window.location.origin);
            finish({ controller: { dispose } });
            await pending;
            expect(dispose).toHaveBeenCalledTimes(1);
            expect(document.querySelector('iframe')).toBeNull();
        } finally {
            Reflect.deleteProperty(window, 'angular');
            jest.dontMock('../../src/ts/shells/bookmarklet/run/runtime');
        }
    });

    it('shows unavailable if runtime initialization throws', async () => {
        jest.resetModules();
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        jest.doMock('../../src/ts/shells/bookmarklet/run/runtime', () => ({
            createStandaloneRuntime: jest.fn().mockRejectedValue(new Error('failed')),
        }));
        Object.defineProperty(window, 'angular', { configurable: true, value: { element: () => ({}) } });
        try {
            await bootStandalone(window, document, base, window.location.origin);
            const frame = document.querySelector('iframe')!;
            const postMessage = jest.fn();
            Object.defineProperty(frame, 'contentWindow', { value: { postMessage } });
            frame.dispatchEvent(new Event('load'));
            expect(postMessage).toHaveBeenCalledWith({ type: 'init', status: 'unavailable' }, base.origin);
            frame.dispatchEvent(new Event('bookmarklet-close'));
        } finally {
            Reflect.deleteProperty(window, 'angular');
            jest.dontMock('../../src/ts/shells/bookmarklet/run/runtime');
            consoleError.mockRestore();
        }
    });

    it('connects a successful runtime to the panel and shows its effective limits', async () => {
        jest.resetModules();
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        const command = jest.fn();
        const limits = {
            exposure: [35],
            target: [0],
            finalExposure: [50],
            finalTarget: [75],
            finalWindow: [true],
            finalWindowDuration: [3600],
            lastMinuteThreshold: [10],
            voteOnlyInLastMinute: [false],
            voteBeforeFinalWindow: [false],
            voteBeforeFinalWindowLeadMin: [15],
        };
        const controls = {
            status: () => 'idle' as const,
            limits: () => formatLimits(limits, 'en'),
            command,
            requestClose: () => true,
            subscribe: () => () => {},
        };
        const create = jest.fn().mockResolvedValue({
            controller: { dispose: jest.fn().mockResolvedValue(undefined) },
            settings: () => ({ exposure: 80, exposureTarget: 0 }),
            setSetting: jest.fn().mockReturnValue(true),
            controls: (format: (value: typeof limits) => string) => {
                expect(format(limits)).toContain('Exposure trigger (%): 35');
                return controls;
            },
        });
        jest.doMock('../../src/ts/shells/bookmarklet/run/runtime', () => ({ createStandaloneRuntime: create }));
        Object.defineProperty(window, 'angular', { configurable: true, value: { element: () => ({}) } });
        try {
            await bootStandalone(window, document, base, window.location.origin);
            expect(create).toHaveBeenCalledTimes(1);
            const frame = document.querySelector('iframe')!;
            const postMessage = jest.fn();
            const frameWindow = { postMessage } as Pick<Window, 'postMessage'> as Window;
            Object.defineProperty(frame, 'contentWindow', { value: frameWindow });
            frame.dispatchEvent(new Event('load'));
            expect(postMessage).toHaveBeenCalledWith({ type: 'init', status: 'idle' }, base.origin);
            frame.dispatchEvent(new Event('bookmarklet-close'));
        } finally {
            Reflect.deleteProperty(window, 'angular');
            jest.dontMock('../../src/ts/shells/bookmarklet/run/runtime');
            consoleError.mockRestore();
        }
    });

    it('removes its own script after loading, including when its script URL is rejected', () => {
        for (const src of [
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js',
            'https://other.example/loader.js',
        ]) {
            const script = document.createElement('script');
            script.src = src;
            const remove = jest.spyOn(script, 'remove');
            Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
            try {
                jest.isolateModules(() => {
                    jest.requireActual('../../src/ts/shells/bookmarklet/loader');
                });
                expect(remove).toHaveBeenCalledTimes(1);
            } finally {
                Reflect.deleteProperty(document, 'currentScript');
            }
        }
    });

    it.each([
        [true, false],
        [false, true],
        [true, true],
    ])('preserves attachment failure when stop=%s and close=%s throw', (stopThrows, closeThrows) => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const setupError = new Error('attach failed');
        const command = jest.fn(() => {
            if (stopThrows) throw new Error('stop failed');
        });
        const requestClose = jest.fn(() => {
            if (closeThrows) throw new Error('close failed');
            return true;
        });
        const controls = {
            status: () => 'idle' as const,
            limits: () => '80%',
            command,
            requestClose,
            subscribe: () => () => {},
        };
        const base = new URL('https://pages.example/bookmarklet/');
        const append = jest.spyOn(document.body, 'append').mockImplementationOnce(() => {
            throw setupError;
        });
        try {
            let caught: unknown;
            try {
                openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
            } catch (error) {
                caught = error;
            }
            expect(caught).toBe(setupError);
            expect(command).toHaveBeenCalledWith('stop');
            expect(requestClose).toHaveBeenCalledTimes(1);
            append.mockRestore();
            openPanel(window, document, base, window.location.origin);
            const frame = document.querySelector('iframe');
            expect(frame).not.toBeNull();
            frame?.dispatchEvent(new Event('bookmarklet-close'));
        } finally {
            append.mockRestore();
            consoleError.mockRestore();
        }
    });

    it('allows a new launch after an attachment failure or navigation during startup', async () => {
        jest.resetModules();
        const originalOrigin = Object.getOwnPropertyDescriptor(window.location, 'origin');
        const originalLanguage = Object.getOwnPropertyDescriptor(window.navigator, 'language');
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const cssKey = '__BOOKMARKLET_STYLES__';
        const manifestKey = '__BOOKMARKLET_MODEL_MANIFEST__';
        const directoryKey = '__BOOKMARKLET_MODEL_DIRECTORY__';
        const originalStyles = Object.getOwnPropertyDescriptor(globalThis, cssKey);
        const dispose = jest.fn().mockResolvedValue(undefined);
        const isAccountReady = jest.fn(() => true);
        const hasPendingAction = jest.fn(() => false);
        const confirm = jest.fn(() => true);
        const confirmDescriptor = Object.getOwnPropertyDescriptor(window, 'confirm');
        const reconcileAction = jest.fn(async (ask: () => boolean) => ask());
        const confirmStart = jest.fn(async (ask: (limits: ActiveLimits) => boolean) =>
            ask({
                exposure: [50],
                target: [0],
                finalExposure: [50],
                finalTarget: [0],
                finalWindow: [false],
                finalWindowDuration: [60],
                lastMinuteThreshold: [5],
                voteOnlyInLastMinute: [false],
                voteBeforeFinalWindow: [false],
                voteBeforeFinalWindowLeadMin: [5],
            }),
        );
        const runtime = {
            api: {},
            isAccountReady,
            hasPendingAction,
            confirmStart,
            reconcileAction,
            dispose,
        };
        const create = jest.fn().mockResolvedValue(runtime);
        const mount = jest
            .fn<ReturnType<typeof mountBookmarkletApp>, Parameters<typeof mountBookmarkletApp>>()
            .mockImplementationOnce(() => {
                throw new Error('attach failed');
            });
        const host = document.createElement('div');
        const unmount = jest.fn(() => host.remove());
        const setPendingAction = jest.fn();
        mount.mockImplementation(() => {
            document.body.append(host);
            return { host, dispose: unmount, setPendingAction };
        });
        const interval = jest.spyOn(window, 'setInterval');
        const model = { dispose: jest.fn(), configure: jest.fn(async () => {}) };
        const configureModel = jest.fn(() => model);
        jest.doMock('../../src/ts/shells/bookmarklet/appRuntime', () => ({ createBookmarkletAppRuntime: create }));
        jest.doMock('../../src/ts/shells/bookmarklet/appPanel', () => ({ mountBookmarkletApp: mount }));
        jest.doMock('../../src/ts/platforms/browser/verifiedModelAssets', () => ({
            createVerifiedModelConfigurator: configureModel,
        }));
        Object.defineProperty(globalThis, cssKey, { configurable: true, value: 'div {}' });
        Object.defineProperty(window, 'confirm', { configurable: true, value: confirm });
        Object.defineProperty(window, 'angular', { configurable: true, value: { element: () => ({}) } });
        Object.defineProperty(window.location, 'origin', { configurable: true, value: 'https://gurushots.com' });
        const load = async () => {
            const script = document.createElement('script');
            script.src = 'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1.2.3/loader.js';
            Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
            await jest.isolateModulesAsync(async () => {
                await import('../../src/ts/shells/bookmarklet/loader');
                await new Promise<void>((resolve) => setTimeout(resolve, 0));
            });
        };
        try {
            await load();
            expect(dispose).toHaveBeenCalledTimes(1);
            create.mockImplementationOnce(async () => {
                window.dispatchEvent(new Event('pagehide'));
                return runtime;
            });
            await load();
            expect(dispose).toHaveBeenCalledTimes(2);
            expect(mount).toHaveBeenCalledTimes(1);
            await load();
            expect(mount).toHaveBeenCalledTimes(2);
            expect(host.isConnected).toBe(true);
            expect(setPendingAction).toHaveBeenLastCalledWith(false);
            hasPendingAction.mockReturnValueOnce(true);
            const monitor = interval.mock.lastCall?.[0];
            if (typeof monitor !== 'function') throw new Error('Expected the account monitor');
            monitor();
            expect(setPendingAction).toHaveBeenLastCalledWith(true);
            const mounted = mount.mock.calls[1][0];
            await expect(mounted.confirmStart?.()).resolves.toBe(true);
            mounted.onReconcile?.();
            await Promise.resolve();
            expect(reconcileAction).toHaveBeenCalledTimes(1);
            expect(confirm).toHaveBeenCalledTimes(2);
            expect(setPendingAction).toHaveBeenLastCalledWith(false);
            reconcileAction.mockRejectedValueOnce(new Error('storage unavailable'));
            mounted.onReconcile?.();
            await Promise.resolve();
            expect(setPendingAction).toHaveBeenLastCalledWith(false);
            isAccountReady.mockReturnValueOnce(false);
            monitor();
            await Promise.resolve();
            expect(dispose).toHaveBeenCalledTimes(3);
            expect(unmount).toHaveBeenCalledTimes(1);

            const manifest = { 'fixture.wasm': { sha256: 'a'.repeat(64), size: 12 } };
            const validDirectory = `model/${'b'.repeat(64)}/`;
            Object.defineProperty(globalThis, manifestKey, { configurable: true, value: manifest });
            isAccountReady.mockReturnValueOnce(false);
            await load();
            expect(dispose).toHaveBeenCalledTimes(4);
            expect(configureModel).not.toHaveBeenCalled();
            Object.defineProperty(globalThis, directoryKey, { configurable: true, value: 'model/invalid/' });
            isAccountReady.mockReturnValueOnce(false);
            await load();
            expect(dispose).toHaveBeenCalledTimes(5);
            expect(configureModel).not.toHaveBeenCalled();
            Object.defineProperty(globalThis, directoryKey, { configurable: true, value: validDirectory });
            await load();
            expect(configureModel).toHaveBeenCalledWith(
                new URL(`https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1.2.3/${validDirectory}`),
                manifest,
                '',
            );
            expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ model }));
            await load();
            expect(dispose).toHaveBeenCalledTimes(6);
            expect(unmount).toHaveBeenCalledTimes(2);
            Reflect.deleteProperty(globalThis, cssKey);
            await load();
            expect(dispose).toHaveBeenCalledTimes(7);
            const fallback = document.querySelector('iframe');
            expect(fallback?.id).toBe('gurushots-auto-vote-bookmarklet');
            await load();
            expect(dispose).toHaveBeenCalledTimes(7);
            expect(document.querySelector('iframe')).toBeNull();
            Object.defineProperty(window, 'angular', { configurable: true, value: {} });
            await load();
            expect(dispose).toHaveBeenCalledTimes(7);
            expect(document.querySelector('iframe')).not.toBeNull();
            await load();
            Object.defineProperty(window, 'angular', { configurable: true, value: { element: () => ({}) } });

            const retained = document.createElement('div');
            retained.id = 'gurushots-auto-vote-bookmarklet';
            document.body.append(retained);
            await load();
            expect(dispose).toHaveBeenCalledTimes(7);
            retained.remove();
            Object.defineProperty(globalThis, cssKey, { configurable: true, value: 'div {}' });
            Object.defineProperty(window.navigator, 'language', { configurable: true, value: 'lv' });
            await load();
            const latvianPanel = mount.mock.lastCall?.[0];
            expect(latvianPanel?.closeLabel).toBe('Aizvērt');
            dispose.mockRejectedValueOnce(new Error('cleanup failed'));
            latvianPanel?.onClose();
            latvianPanel?.onClose();
            const instance = Symbol.for('gurushots-auto-vote.bookmarklet');
            const replacement = jest.fn();
            Reflect.set(window, instance, replacement);
            await Promise.resolve();
            expect(dispose).toHaveBeenCalledTimes(8);
            expect(Reflect.get(window, instance)).toBe(replacement);
            Reflect.deleteProperty(window, instance);

            jest.resetModules();
            jest.doMock('../../src/ts/shells/bookmarklet/appPanel', () => {
                window.dispatchEvent(new Event('pagehide'));
                return { mountBookmarkletApp: mount };
            });
            await load();
            expect(dispose).toHaveBeenCalledTimes(9);
            expect(host.isConnected).toBe(false);

            Reflect.deleteProperty(globalThis, cssKey);
            const mountedCount = mount.mock.calls.length;
            for (const trigger of ['pagehide', 'repeat']) {
                const pending = Promise.withResolvers<void>();
                dispose.mockReturnValueOnce(pending.promise);
                await load();
                if (trigger === 'pagehide') window.dispatchEvent(new Event('pagehide'));
                else await load();
                pending.resolve();
                await Promise.resolve();
                expect(document.querySelector('iframe')).toBeNull();
                expect(mount).toHaveBeenCalledTimes(mountedCount);
            }
            expect(dispose).toHaveBeenCalledTimes(11);
        } finally {
            window.dispatchEvent(new Event('pagehide'));
            interval.mockRestore();
            consoleError.mockRestore();
            if (originalLanguage) Object.defineProperty(window.navigator, 'language', originalLanguage);
            else Reflect.deleteProperty(window.navigator, 'language');
            Reflect.deleteProperty(document, 'currentScript');
            Reflect.deleteProperty(window, 'angular');
            if (confirmDescriptor) Object.defineProperty(window, 'confirm', confirmDescriptor);
            else Reflect.deleteProperty(window, 'confirm');
            Reflect.deleteProperty(globalThis, manifestKey);
            Reflect.deleteProperty(globalThis, directoryKey);
            if (originalOrigin) Object.defineProperty(window.location, 'origin', originalOrigin);
            else Reflect.deleteProperty(window.location, 'origin');
            if (originalStyles) Object.defineProperty(globalThis, cssKey, originalStyles);
            else Reflect.deleteProperty(globalThis, cssKey);
            jest.dontMock('../../src/ts/shells/bookmarklet/appRuntime');
            jest.dontMock('../../src/ts/shells/bookmarklet/appPanel');
            jest.dontMock('../../src/ts/platforms/browser/verifiedModelAssets');
        }
    });

    it('toggles one frame and only accepts a close message from that frame', () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const button = document.createElement('button');
        document.body.append(button);
        button.focus();
        const base = new URL('https://pages.example/bookmarklet/');
        openPanel(window, document, base, window.location.origin);
        const frame = document.querySelector('iframe');
        const postMessage = jest.fn();
        const frameWindow = { postMessage } as Pick<Window, 'postMessage'> as Window;
        Object.defineProperty(frame!, 'contentWindow', { value: frameWindow });
        frame?.dispatchEvent(new Event('load'));
        expect(postMessage).toHaveBeenCalledWith({ type: 'init' }, base.origin);
        expect(frame?.referrerPolicy).toBe('no-referrer');
        expect(frame?.src).toBe('https://pages.example/bookmarklet/remote/');
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: window, data: { type: 'close' } }),
        );
        expect(document.querySelector('iframe')).toBe(frame);
        for (const data of [null, 'close', { unrelated: 'close' }, { type: 'init' }]) {
            window.dispatchEvent(new MessageEvent('message', { origin: base.origin, source: frameWindow, data }));
            expect(document.querySelector('iframe')).toBe(frame);
        }
        window.dispatchEvent(
            new MessageEvent('message', {
                origin: base.origin,
                source: frameWindow,
                data: { type: 'close', extra: true },
            }),
        );
        expect(document.querySelector('iframe')).toBe(frame);
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'close' } }),
        );
        expect(document.querySelector('iframe')).toBeNull();
        expect(document.activeElement).toBe(button);
        openPanel(window, document, base, window.location.origin);
        button.remove();
        openPanel(window, document, base, window.location.origin);
        expect(document.querySelector('iframe')).toBeNull();
        consoleError.mockRestore();
    });

    it('closes a frame left by the retained loader', () => {
        const frame = document.createElement('div');
        frame.id = 'gurushots-auto-vote-bookmarklet';
        const close = jest.fn();
        frame.addEventListener('bookmarklet-close', close);
        document.body.append(frame);
        openPanel(window, document, new URL('https://pages.example/bookmarklet/'), window.location.origin);
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('routes a retained loader frame through the existing close event during boot', async () => {
        const frame = document.createElement('div');
        frame.id = 'gurushots-auto-vote-bookmarklet';
        const close = jest.fn();
        frame.addEventListener('bookmarklet-close', close);
        document.body.append(frame);
        await bootStandalone(window, document, new URL('https://pages.example/bookmarklet/'), window.location.origin);
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('mounts only after the parent sends the exact initialization message', () => {
        const postMessage = jest.fn();
        const parent = { postMessage } as Pick<Window, 'postMessage'> as Window;
        const original = Object.getOwnPropertyDescriptor(window, 'parent');
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        document.body.innerHTML = '<div id="root"></div>';
        startPanel(window, document, 'https://host.example');
        const root = document.getElementById('root')!;
        window.dispatchEvent(
            new MessageEvent('message', { origin: 'https://wrong.example', source: parent, data: { type: 'init' } }),
        );
        window.dispatchEvent(
            new MessageEvent('message', { origin: 'https://host.example', source: window, data: { type: 'init' } }),
        );
        window.dispatchEvent(
            new MessageEvent('message', {
                origin: 'https://host.example',
                source: parent,
                data: { type: 'init', extra: true },
            }),
        );
        expect(root.childElementCount).toBe(0);
        window.dispatchEvent(
            new MessageEvent('message', { origin: 'https://host.example', source: parent, data: { type: 'init' } }),
        );
        if (original) Object.defineProperty(window, 'parent', original);
        expect(root.querySelector('a')?.rel).toBe('noopener noreferrer');
        expect(root.querySelector('[role="status"]')?.textContent).toContain('Install the current bookmark');
        expect(root.querySelector<HTMLButtonElement>('button')?.disabled).toBe(true);
    });

    it('passes validated commands to the control port and keeps the panel open during settlement', () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        const command = jest.fn();
        const close = jest.fn().mockReturnValueOnce(false).mockReturnValue(true);
        const unsubscribe = jest.fn();
        const save = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
        let publish: (status: StandaloneStatus) => void = () => {};
        let state: StandaloneStatus = 'idle';
        let limits = 'Exposure target: 80%';
        const controls = {
            status: () => state,
            limits: () => limits,
            command,
            requestClose: close,
            settings: { read: () => ({ exposure: 80, exposureTarget: 0 }), save },
            subscribe: (listener: (status: StandaloneStatus) => void) => {
                publish = listener;
                return unsubscribe;
            },
        };
        openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
        const frame = document.querySelector('iframe')!;
        const postMessage = jest.fn();
        const frameWindow = { postMessage } as Pick<Window, 'postMessage'> as Window;
        Object.defineProperty(frame, 'contentWindow', { value: frameWindow });
        frame.dispatchEvent(new Event('load'));
        expect(postMessage).toHaveBeenCalledWith({ type: 'init', status: 'idle' }, base.origin);
        publish('running');
        expect(postMessage).toHaveBeenLastCalledWith({ type: 'status', status: 'running' }, base.origin);
        for (const data of [{ type: 'start', extra: 1 }, { type: 'unknown' }])
            window.dispatchEvent(new MessageEvent('message', { origin: base.origin, source: frameWindow, data }));
        expect(command).not.toHaveBeenCalled();
        const confirm = jest.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
        Object.defineProperty(window, 'confirm', { configurable: true, value: confirm });
        state = 'running';
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'start' } }),
        );
        state = 'idle';
        limits = '';
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'start' } }),
        );
        expect(confirm).not.toHaveBeenCalled();
        limits = 'Exposure target: 80%';
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'start' } }),
        );
        expect(command).not.toHaveBeenCalled();
        const language = jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('lv-LV');
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'start' } }),
        );
        expect(command).toHaveBeenCalledWith('start');
        expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Exposure target: 80%'));
        expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Sākt automātisko balsošanu'));
        expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Vispirms apturiet citas Auto Vote sesijas.'));
        language.mockRestore();
        confirm.mockClear();
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'reconcile' } }),
        );
        expect(confirm).not.toHaveBeenCalled();
        state = 'uncertain';
        confirm.mockReset().mockReturnValueOnce(false).mockReturnValueOnce(true);
        command.mockClear();
        const reconcileLanguage = jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('lv-LV');
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'reconcile' } }),
        );
        expect(command).not.toHaveBeenCalled();
        expect(confirm).toHaveBeenLastCalledWith('Vai pārbaudījāt pēdējo balsojumu vietnē GuruShots?');
        reconcileLanguage.mockRestore();
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'reconcile' } }),
        );
        expect(command).toHaveBeenCalledTimes(1);
        expect(command).toHaveBeenCalledWith('reconcile');
        expect(confirm).toHaveBeenLastCalledWith('Have you checked the last vote on GuruShots?');
        state = 'idle';
        command.mockClear();
        confirm.mockImplementationOnce(() => {
            window.dispatchEvent(new Event('pagehide'));
            return true;
        });
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'start' } }),
        );
        expect(command).toHaveBeenCalledWith('stop');
        expect(command).not.toHaveBeenCalledWith('start');
        command.mockClear();
        const prompt = jest
            .fn()
            .mockReturnValueOnce(null)
            .mockReturnValueOnce('bad')
            .mockReturnValueOnce('75')
            .mockReturnValueOnce('0');
        const alert = jest.fn();
        Object.defineProperty(window, 'prompt', { configurable: true, value: prompt });
        Object.defineProperty(window, 'alert', { configurable: true, value: alert });
        state = 'running';
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'edit-exposure' } }),
        );
        expect(prompt).not.toHaveBeenCalled();
        state = 'idle';
        for (const type of ['edit-exposure', 'edit-exposure', 'edit-exposure', 'edit-target'])
            window.dispatchEvent(
                new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type } }),
            );
        expect(save).toHaveBeenNthCalledWith(1, 'exposure', 75);
        expect(save).toHaveBeenNthCalledWith(2, 'exposureTarget', 0);
        expect(alert).toHaveBeenCalledTimes(2);
        expect(command).not.toHaveBeenCalled();
        const editLanguage = jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('lv-LV');
        prompt.mockReturnValueOnce(null);
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'edit-target' } }),
        );
        expect(prompt).toHaveBeenLastCalledWith(expect.stringContaining('Kopējais ekspozīcijas mērķis'), '0');
        editLanguage.mockRestore();
        Reflect.deleteProperty(window, 'prompt');
        Reflect.deleteProperty(window, 'alert');
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'stop' } }),
        );
        expect(command).toHaveBeenLastCalledWith('stop');
        command.mockClear();
        window.dispatchEvent(new Event('pagehide'));
        expect(command).toHaveBeenCalledWith('stop');
        Reflect.deleteProperty(window, 'confirm');
        openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
        expect(document.querySelector('iframe')).toBe(frame);
        expect(command).toHaveBeenLastCalledWith('stop');
        publish('idle');
        expect(document.querySelector('iframe')).toBeNull();
        frame.dispatchEvent(new Event('bookmarklet-close'));
        expect(unsubscribe).toHaveBeenCalledTimes(1);
        command.mockClear();
        window.dispatchEvent(new Event('pagehide'));
        expect(command).not.toHaveBeenCalled();
        consoleError.mockRestore();
    });

    it('stops and restores a removed panel until settlement finishes', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        let publish: (status: StandaloneStatus) => void = () => {};
        const command = jest.fn();
        const close = jest.fn().mockReturnValueOnce(false).mockReturnValue(true);
        const controls = {
            status: () => 'running' as const,
            limits: () => 'Exposure target: 80%',
            command,
            requestClose: close,
            subscribe: (listener: (status: StandaloneStatus) => void) => {
                publish = listener;
                return () => {};
            },
        };
        openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
        const frame = document.querySelector('iframe')!;
        frame.remove();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(command).toHaveBeenCalledWith('stop');
        expect(document.querySelector('iframe')).toBe(frame);
        publish('idle');
        expect(document.querySelector('iframe')).toBeNull();
        consoleError.mockRestore();
    });

    it('cleans up an unexpectedly removed panel when no submission is settling', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        const command = jest.fn();
        const controls = {
            status: () => 'idle' as const,
            limits: () => '80%',
            command,
            requestClose: () => true,
            subscribe: () => () => {},
        };
        openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
        document.querySelector('iframe')!.remove();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(command).toHaveBeenCalledWith('stop');
        expect(document.querySelector('iframe')).toBeNull();
        consoleError.mockRestore();
    });

    it('stops when an ancestor containing the panel is removed', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        const wrapper = document.createElement('div');
        document.body.append(wrapper);
        const append = jest.spyOn(document.body, 'append').mockImplementation((...nodes) => wrapper.append(...nodes));
        const command = jest.fn();
        const controls = {
            status: () => 'idle' as const,
            limits: () => '80%',
            command,
            requestClose: () => true,
            subscribe: () => () => {},
        };
        openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
        wrapper.remove();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(command).toHaveBeenCalledWith('stop');
        append.mockRestore();
        consoleError.mockRestore();
    });

    it('ignores a settings command when the port has no settings', () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        const controls = {
            status: () => 'idle' as const,
            limits: () => '80%',
            command: jest.fn(),
            requestClose: () => true,
            subscribe: () => () => {},
        };
        openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
        const frame = document.querySelector('iframe')!;
        const frameWindow = { postMessage: jest.fn() } as Pick<Window, 'postMessage'> as Window;
        Object.defineProperty(frame, 'contentWindow', { value: frameWindow });
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'edit-exposure' } }),
        );
        expect(controls.command).not.toHaveBeenCalled();
        frame.dispatchEvent(new Event('bookmarklet-close'));
        consoleError.mockRestore();
    });

    it('stops if the site removes and immediately reinserts the panel', async () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const base = new URL('https://pages.example/bookmarklet/');
        const command = jest.fn();
        const controls = {
            status: () => 'running' as const,
            limits: () => '80%',
            command,
            requestClose: () => true,
            subscribe: () => () => {},
        };
        openStandalonePanel({ win: window, doc: document, base, hostOrigin: window.location.origin, controls });
        const frame = document.querySelector('iframe')!;
        frame.remove();
        document.body.append(frame);
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(command).toHaveBeenCalledWith('stop');
        expect(document.querySelector('iframe')).toBeNull();
        consoleError.mockRestore();
    });

    it('proves the development capability only to its parent and omits pairing', () => {
        const postMessage = jest.fn();
        const parent = { postMessage } as Pick<Window, 'postMessage'> as Window;
        const original = Object.getOwnPropertyDescriptor(window, 'parent');
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        document.body.innerHTML = '<div id="root"></div>';
        const origin = 'https://host.example';
        try {
            startPanel(window, document, origin, 'secret');
            window.dispatchEvent(
                new MessageEvent('message', {
                    origin: 'https://wrong.example',
                    source: parent,
                    data: { type: 'probe' },
                }),
            );
            window.dispatchEvent(new MessageEvent('message', { origin, source: window, data: { type: 'probe' } }));
            expect(postMessage).not.toHaveBeenCalled();
            window.dispatchEvent(new MessageEvent('message', { origin, source: parent, data: { type: 'probe' } }));
            expect(postMessage).toHaveBeenCalledWith({ type: 'ready', capability: 'secret' }, origin);
            window.dispatchEvent(
                new MessageEvent('message', { origin, source: parent, data: { type: 'init', status: 'idle' } }),
            );
            expect(document.querySelector('a')).toBeNull();
            document.querySelector('button')?.click();
            expect(postMessage).toHaveBeenLastCalledWith({ type: 'start', capability: 'secret' }, origin);
        } finally {
            if (original) Object.defineProperty(window, 'parent', original);
        }
    });

    it('provides Latvian controls and targets the verified parent on close', () => {
        const postMessage = jest.fn();
        const parent = { postMessage } as Pick<Window, 'postMessage'> as Window;
        const original = Object.getOwnPropertyDescriptor(window, 'parent');
        const language = jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('lv-LV');
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        const origin = 'https://host.example';
        try {
            startPanel(window, document, origin);
            window.dispatchEvent(
                new MessageEvent('message', { origin, source: parent, data: { type: 'status', status: 'idle' } }),
            );
            for (const data of [null, 'init', { unrelated: 'init' }, { type: 'close' }, { type: 'init' }]) {
                window.dispatchEvent(new MessageEvent('message', { origin, source: parent, data }));
            }
            document.body.innerHTML = '<div id="root"></div>';
            window.dispatchEvent(new MessageEvent('message', { origin, source: parent, data: { type: 'init' } }));
            expect(document.documentElement.lang).toBe('lv');
            expect(document.querySelector('a')?.textContent).toBe('Atvērt attālināto piekļuvi');
            [...document.querySelectorAll('button')].find((button) => button.textContent === 'Aizvērt')?.click();
            expect(postMessage).toHaveBeenCalledWith({ type: 'close' }, origin);
        } finally {
            if (original) Object.defineProperty(window, 'parent', original);
            document.documentElement.lang = '';
            language.mockRestore();
        }
    });

    it('accepts bounded status only from the parent and sends distinct commands', () => {
        const postMessage = jest.fn();
        const parent = { postMessage } as Pick<Window, 'postMessage'> as Window;
        const original = Object.getOwnPropertyDescriptor(window, 'parent');
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        document.body.innerHTML = '<div id="root"></div>';
        const origin = 'https://host.example';
        try {
            startPanel(window, document, origin);
            const send = (data: object, source = parent, from = origin): void => {
                window.dispatchEvent(new MessageEvent('message', { origin: from, source, data }));
            };
            send({ type: 'init' });
            const buttons = [...document.querySelectorAll('button')];
            const [start, stop, reconcile] = buttons;
            const link = document.querySelector('a')!;
            expect(link.hasAttribute('href')).toBe(true);
            for (const data of [
                { type: 'status', status: 'idle', extra: 1 },
                { type: 'status', status: 'other' },
            ])
                send(data);
            send({ type: 'status', status: 'idle' }, window);
            send({ type: 'status', status: 'idle' }, parent, 'https://wrong.example');
            expect(start.disabled).toBe(true);
            send({ type: 'status', status: 'idle' });
            expect(start.disabled).toBe(false);
            start.click();
            expect(postMessage).toHaveBeenLastCalledWith({ type: 'start' }, origin);
            expect(link.hasAttribute('href')).toBe(false);
            send({ type: 'status', status: 'stopping' });
            expect(stop.disabled).toBe(false);
            stop.click();
            expect(postMessage).toHaveBeenLastCalledWith({ type: 'stop' }, origin);
            send({ type: 'status', status: 'uncertain' });
            expect(link.getAttribute('aria-disabled')).toBe('true');
            expect(reconcile.hidden).toBe(false);
            reconcile.click();
            expect(postMessage).toHaveBeenLastCalledWith({ type: 'reconcile' }, origin);
            send({ type: 'status', status: 'idle' });
            expect(link.target).toBe('_blank');
            expect(link.rel).toBe('noopener noreferrer');
            expect(link.hasAttribute('href')).toBe(true);
            send({ type: 'status', status: 'pending-unavailable' });
            expect(start.hidden).toBe(true);
            expect(reconcile.hidden).toBe(true);
            expect(buttons[3].hidden).toBe(true);
            expect(buttons[4].hidden).toBe(true);
            expect(link.hasAttribute('href')).toBe(false);
            expect(link.hidden).toBe(true);
        } finally {
            if (original) Object.defineProperty(window, 'parent', original);
        }
    });

    it('applies the initial standalone status before allowing pairing', () => {
        const parent = { postMessage: jest.fn() } as Pick<Window, 'postMessage'> as Window;
        const original = Object.getOwnPropertyDescriptor(window, 'parent');
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        document.body.innerHTML = '<div id="root"></div>';
        try {
            startPanel(window, document, 'https://host.example');
            window.dispatchEvent(
                new MessageEvent('message', {
                    origin: 'https://host.example',
                    source: parent,
                    data: { type: 'init', status: 'uncertain' },
                }),
            );
            expect(document.querySelector('a')?.hasAttribute('href')).toBe(false);
            expect(document.querySelector('[role="status"]')?.textContent).toContain('Check the last vote');
        } finally {
            if (original) Object.defineProperty(window, 'parent', original);
        }
    });
});
