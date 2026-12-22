import { installPlatform, installedPlatform, unsupportedScenarioHostStatus } from '../../../core/platform/port';
import { createWebviewPlatform } from '../../../platforms/webview';
import { createBrowserStorage } from './storage';
import type { BrowserScope } from './storage';
import type { Platform } from '../../../core/platform/port';

const slot = Symbol.for('gurushots.bookmarklet.platform');
type Context = { platform: Platform; scope: BrowserScope };
type Globals = typeof globalThis & { [slot]?: Context };

export function installBookmarkletPlatform(storage: Storage, scope: BrowserScope): void {
    const globals = globalThis as Globals;
    let context = globals[slot];
    if (context) {
        if (installedPlatform() !== context.platform) throw new Error('Platform unavailable');
        context.scope = scope;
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
        windows: { broadcastSettingsChanged: () => {}, broadcastEvent: () => {}, afterWipe: () => {} },
    });
    context = { platform: browser, scope };
    const state = context;
    browser.storage = createBrowserStorage(storage, () => state.scope);
    browser.capabilities.suppressLogs = true;
    browser.capabilities.snapAllowed = false;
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
    browser.assets.visionModel.bundled = async () => false;
    installPlatform(browser);
    globals[slot] = context;
}
