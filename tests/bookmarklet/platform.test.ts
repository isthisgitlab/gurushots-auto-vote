/** @jest-environment @happy-dom/jest-environment */
import { webcrypto } from 'node:crypto';
import { invalid } from '../helpers/invalid';
import { installedPlatform, installPlatform, resetPlatformForTests } from '../../src/ts/core/platform/port';
import { installBookmarkletPlatform } from '../../src/ts/shells/bookmarklet/run/platform';
import { createStandaloneRuntime } from '../../src/ts/shells/bookmarklet/run/runtime';
import type { SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';

const slot = Symbol.for('gurushots.bookmarklet.platform');

test('installs a scoped platform and runs an offline page fixture', async () => {
    const previous = installedPlatform();
    resetPlatformForTests();
    Reflect.deleteProperty(globalThis, slot);
    localStorage.clear();
    Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: {
            request: async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
                callback({ name: 'fixture', mode: 'exclusive' }),
        },
    });
    let account = 'account-fixture';
    document.body.innerHTML = '<my-challenges-current></my-challenges-current>';
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ logged_in: true, id: account }) }) }),
        }),
    };
    try {
        const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
        expect(runtime).not.toBeNull();
        if (!runtime) return;
        const browser = installedPlatform();
        expect(browser?.capabilities.suppressLogs).toBe(true);
        expect(browser?.capabilities.snapAllowed).toBe(false);
        expect(browser?.paths.isSourceCode()).toBe(true);
        browser?.windows.broadcastSettingsChanged({});
        browser?.windows.broadcastEvent(invalid('fixture'), null);
        browser?.windows.afterWipe();
        expect(await browser?.wipe.nativeWipe()).toBeNull();
        await expect(browser?.http.adapter?.(invalid({}))).rejects.toThrow('Unavailable');
        expect(await browser?.assets.visionModel.bundled()).toBe(false);
        await expect(browser?.assets.readText('fixture')).rejects.toThrow('Unavailable');
        await expect(browser?.assets.readJson('fixture')).rejects.toThrow('Unavailable');
        expect(runtime.setSetting('exposure', 60)).toBe(true);
        expect(runtime.setSetting('exposure', 200)).toBe(false);
        expect(runtime.settings().exposure).toBe(60);
        expect(await createStandaloneRuntime({ win: window, doc: document, angular })).toBe(runtime);
        account = 'other-fixture';
        expect(runtime.setSetting('exposure', 50)).toBe(false);
        await runtime.controller.dispose();
        installBookmarkletPlatform(localStorage, { account: 'new-scope', challenges: new Map() });
        resetPlatformForTests();
        expect(() => installBookmarkletPlatform(localStorage, { account: 'new-scope', challenges: new Map() })).toThrow(
            'Platform unavailable',
        );
    } finally {
        resetPlatformForTests();
        Reflect.deleteProperty(globalThis, slot);
        if (previous) installPlatform(previous);
        localStorage.clear();
        document.body.innerHTML = '';
    }
});
