import { installPlatform, installedPlatform, unsupportedScenarioHostStatus } from '../../../core/platform/port';
import { createWebviewPlatform } from '../../../platforms/webview';
import { createBrowserStorage } from './storage';
import { extractBrowserVideoFrames } from '../../../platforms/browser/videoFrames';
import type { BrowserScope } from './storage';
import type { Platform, PlatformWindows } from '../../../core/platform/port';

const slot = Symbol.for('gurushots.bookmarklet.platform');
type ScopedPlatform = {
    ownsAccount(account: string): boolean;
    isActive(): boolean;
    windows: PlatformWindows;
    configureTransformers?: Platform['assets']['visionModel']['configureTransformers'];
};
type Context = { platform: Platform; scope: BrowserScope; scoped?: ScopedPlatform };
type Globals = typeof globalThis & { [slot]?: Context };

export function installBookmarkletPlatform(storage: Storage, scope: BrowserScope, scoped?: ScopedPlatform): void {
    const globals = globalThis as Globals;
    let context = globals[slot];
    if (context) {
        if (installedPlatform() !== context.platform) throw new Error('Platform unavailable');
        if (
            Boolean(context.scoped) !== Boolean(scoped) ||
            (context.scoped && (context.scoped.isActive() || context.scope.account !== scope.account))
        )
            throw new Error('Platform already in use');
        context.scope = scope;
        context.scoped = scoped;
        return;
    }
    const browser = createWebviewPlatform({
        cas: null,
        nativeWipe: async () => null,
        native: {
            autovote: null,
            foregroundService: null,
            apkInstaller: null,
            readScenarioHostStatus: unsupportedScenarioHostStatus,
        },
        windows: {
            broadcastSettingsChanged: (settings) => context?.scoped?.windows.broadcastSettingsChanged(settings),
            broadcastEvent: (channel, payload) => context?.scoped?.windows.broadcastEvent(channel, payload),
            afterWipe: () => context?.scoped?.windows.afterWipe(),
        },
    });
    context = { platform: browser, scope, scoped };
    const state = context;
    browser.storage = createBrowserStorage(
        storage,
        () => state.scope,
        state.scoped ? (account) => state.scoped?.ownsAccount(account) === true : undefined,
    );
    browser.capabilities.suppressLogs = true;
    Object.defineProperty(browser.capabilities, 'snapAllowed', {
        get: () => Boolean(state.scoped?.configureTransformers),
    });
    browser.paths.isSourceCode = () => true;
    browser.http = {
        adapter: async () => {
            throw new Error('Unavailable');
        },
    };
    browser.assets.readText = async () => {
        throw new Error('Unavailable');
    };
    browser.assets.readJson = async () => {
        throw new Error('Unavailable');
    };
    browser.assets.videoFrames = extractBrowserVideoFrames;
    browser.assets.visionModel.bundled = async () => Boolean(state.scoped?.configureTransformers);
    browser.assets.visionModel.configureTransformers = async (env) => {
        if (!state.scoped?.configureTransformers) throw new Error('Model unavailable');
        await state.scoped.configureTransformers(env);
    };
    installPlatform(browser);
    globals[slot] = context;
}
