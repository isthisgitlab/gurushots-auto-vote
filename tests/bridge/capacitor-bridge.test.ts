/**
 * Capacitor bridge — the window.api surface on Android. Covers the in-process
 * pub/sub, the GitHub-Releases update flow (check → download → install), the
 * send-style login/logout hints, and the mobile window-control fallbacks.
 * The ipc handler modules and update services are mocked so the bridge can be
 * installed without a WebView.
 */

import type * as bridgeModule from '../../src/ts/shells/capacitor/bridge/capacitor';
import type * as settingsModule from '../../src/ts/core/settings';
import type * as updateCheckerModule from '../../src/ts/core/services/UpdateChecker';
import type * as installerModule from '../../src/ts/shells/capacitor/AndroidUpdateInstaller';
import type * as logHandlersModule from '../../src/ts/core/ipc/log.handlers';
import type * as nativeAutovoteModule from '../../src/ts/shells/capacitor/NativeAutovoteBridge';
import type * as scenarioLifecycleModule from '../../src/ts/core/settings/scenarioLifecycle';
import type * as effectiveEventsModule from '../../src/ts/core/services/effectiveEvents';
import type * as authModule from '../../src/ts/core/services/auth';
import type * as loggerModule from '../../src/ts/core/logger';
import type { CategoryLogger, GuiLogSink } from '../../src/ts/core/logger';
import type { CapacitorGlobals } from '../../src/ts/core/types/capacitor';
import type { WindowApi } from '../../src/ts/core/types/ipc';
import { invalid } from '../helpers/invalid';
import { resetPlatformKind } from '../helpers/platformKind';
import { platformKind } from '../../src/ts/core/platform/kind';

jest.mock('../../src/ts/core/ipc/settings.handlers', () => ({
    buildHandlers: () => ({ 'get-settings': jest.fn(async () => ({ theme: 'dark' })) }),
}));
jest.mock('../../src/ts/core/ipc/voting.handlers', () => ({
    buildHandlers: () => ({ 'gui-vote': jest.fn(async (_event) => ({ success: true, via: 'gui-vote' })) }),
}));
const mockLogBuildHandlers = jest.fn<ReturnType<typeof logHandlersModule.buildHandlers>, []>(() =>
    invalid<ReturnType<typeof logHandlersModule.buildHandlers>>({}),
);
jest.mock('../../src/ts/core/ipc/log.handlers', () => ({ buildHandlers: mockLogBuildHandlers }));
jest.mock('../../src/ts/core/ipc/actions.handlers', () => ({
    buildHandlers: () => ({
        'apply-boost-to-entry': jest.fn(async (_event: unknown, id: string | number) => ({ success: true, id })),
    }),
}));
jest.mock('../../src/ts/core/ipc/computations.handlers', () => ({ buildHandlers: () => ({}) }));
jest.mock('../../src/ts/core/ipc/currency.handlers', () => ({ buildHandlers: () => ({}) }));
jest.mock('../../src/ts/shells/capacitor/AndroidUpdateInstaller', () => ({ downloadAndInstall: jest.fn() }));
const mockHasBundledModel = jest.fn(async () => true);
jest.mock('../../src/ts/core/services/visionVerifier', () => ({ hasBundledModel: mockHasBundledModel }));
jest.mock('../../src/ts/core/services/UpdateChecker', () => ({
    checkForUpdates: jest.fn(),
    getReleasesUrl: () => 'https://example.com/releases',
}));
jest.mock('../../src/ts/core/services/auth', () => {
    class LogoutNotSavedError extends Error {}
    return { logout: jest.fn(async () => true), LogoutNotSavedError };
});
jest.mock('../../src/ts/core/settings', () => ({
    getSetting: jest.fn(),
    setSetting: jest.fn(),
    seedIntentProfiles: jest.fn(),
    getPhotoPools: jest.fn(() => ({ pool: ['1', '2'] })),
    recordFullStop: jest.fn(async () => ({ ok: true, epoch: 9 })),
}));
jest.mock('../../src/ts/shells/capacitor/NativeAutovoteBridge', () => ({ stopAll: jest.fn() }));
jest.mock('../../src/ts/core/settings/scenarioLifecycle', () => ({ refreshStopFenceAsync: jest.fn(async () => true) }));
jest.mock('../../src/ts/core/services/effectiveEvents', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/services/effectiveEvents')>(
        '../../src/ts/core/services/effectiveEvents',
    ),
    announceEffectiveChange: jest.fn(),
}));

import pkg = require('../../package.json');

const g = globalThis as CapacitorGlobals & { api?: object; sendLogToGUI?: GuiLogSink };

describe('Capacitor bridge', () => {
    let api: WindowApi;
    let bridge: typeof bridgeModule;
    let settings: jest.MockedObject<typeof settingsModule>;
    let updateChecker: jest.MockedObject<typeof updateCheckerModule>;
    let installer: jest.MockedObject<typeof installerModule>;
    let auth: jest.MockedObject<typeof authModule>;
    let log: jest.Mocked<Pick<CategoryLogger, 'error' | 'warning' | 'info' | 'debug'>>;

    beforeEach(() => {
        delete g.api;
        jest.resetModules();
        settings = jest.mocked(require('../../src/ts/core/settings') as typeof settingsModule);
        updateChecker = jest.mocked(require('../../src/ts/core/services/UpdateChecker') as typeof updateCheckerModule);
        installer = jest.mocked(
            require('../../src/ts/shells/capacitor/AndroidUpdateInstaller') as typeof installerModule,
        );
        auth = jest.mocked(require('../../src/ts/core/services/auth') as typeof authModule);
        log = { error: jest.fn(), warning: jest.fn(), info: jest.fn(), debug: jest.fn() };
        jest.mocked(require('../../src/ts/core/logger') as typeof loggerModule).withCategory.mockReturnValue(
            invalid(log),
        );
        bridge = require('../../src/ts/shells/capacitor/bridge/capacitor') as typeof bridge;
        api = bridge.installBridge();
    });

    afterEach(() => {
        delete g.api;
        delete g.sendLogToGUI;
        delete g.Capacitor;
        resetPlatformKind();
    });

    describe('installation', () => {
        test('the remote-access pairing channels answer not-applicable on Android', async () => {
            for (const method of ['getRemoteAccess', 'setRemoteAccess', 'resetRemotePairing', 'logRemoteInfo']) {
                await expect(
                    (api as unknown as Record<string, () => Promise<{ success: boolean; error: string }>>)[method](),
                ).resolves.toEqual({
                    success: false,
                    error: expect.stringContaining('Remote access pairing is not available in the Android app'),
                });
            }
        });

        test('exposes the api on globalThis and adapts (event, ...args) handlers to (...args)', async () => {
            expect(g.api).toBe(api);
            // Installing reads and writes no setting: the stored ones are not hydrated yet (see seedBridgeProfiles).
            expect(settings.seedIntentProfiles).not.toHaveBeenCalled();
            await expect(api.getSettings()).resolves.toEqual({ theme: 'dark' });
            // The scenario lifecycle channels are answered in-process too (scenarios.handlers spreads them in).
            await expect(api.getPhotoPools()).resolves.toEqual({ success: true, pools: { pool: ['1', '2'] } });
            await expect(api.armAutovote(invalid<number>(-1))).resolves.toEqual({
                success: false,
                error: 'invalid-args',
            });
            await expect(api.guiVote()).resolves.toEqual({ success: true, via: 'gui-vote' });
        });

        test('names the channel to the debug log when it is on', async () => {
            const logger = jest.mocked(require('../../src/ts/core/logger') as typeof loggerModule);
            logger.debugLogEnabled.mockReturnValue(true);
            try {
                await api.guiVote();
                expect(logger.writeDebug).toHaveBeenCalledWith('ipc-in', 'gui-vote', { channel: 'gui-vote', args: [] });
            } finally {
                logger.debugLogEnabled.mockReturnValue(false);
            }
        });

        test('mirrors the manifest aliases onto their target channel methods', async () => {
            expect(api.applyBoost).toBe(api.applyBoostToEntry);
            await expect(invalid<(entryId: string) => Promise<unknown>>(api.applyBoost)('e1')).resolves.toEqual({
                success: true,
                id: 'e1',
            });
        });

        test('the intent profiles are seeded by seedBridgeProfiles, not by the installation', () => {
            bridge.seedBridgeProfiles();

            expect(settings.seedIntentProfiles).toHaveBeenCalledTimes(1);
        });

        test('marks the platform kind capacitor when the runtime probes native', () => {
            g.Capacitor = { isNativePlatform: () => true };
            bridge.installBridge();

            expect(platformKind()).toBe('capacitor');
        });

        test('does not mark when the Capacitor runtime is absent (no probe to ask)', () => {
            bridge.installBridge();

            expect(platformKind()).toBe('electron');
        });

        test('does not mark when the probe answers false (a Capacitor web target)', () => {
            g.Capacitor = { isNativePlatform: () => false };
            bridge.installBridge();

            expect(platformKind()).toBe('electron');
        });

        test('marks the kind before a later install step throws, so a failed install still reads capacitor', () => {
            g.Capacitor = { isNativePlatform: () => true };
            mockLogBuildHandlers.mockImplementationOnce(() => {
                throw new Error('log handlers unavailable');
            });

            expect(() => bridge.installBridge()).toThrow('log handlers unavailable');

            expect(platformKind()).toBe('capacitor');
        });

        test('a failing intent-profile seed is logged and does not throw', () => {
            settings.seedIntentProfiles.mockImplementationOnce(() => {
                throw new Error('prefs unavailable');
            });

            expect(() => bridge.seedBridgeProfiles()).not.toThrow();

            expect(log.warning).toHaveBeenCalledWith('Intent profile seeding failed (non-fatal):', expect.any(Error));
        });
    });

    describe("the user's full Stop", () => {
        let nativeAutovote: jest.MockedObject<typeof nativeAutovoteModule>;
        let scenarioLifecycle: jest.MockedObject<typeof scenarioLifecycleModule>;
        let effectiveEvents: jest.MockedObject<typeof effectiveEventsModule>;

        beforeEach(() => {
            nativeAutovote = jest.mocked(
                require('../../src/ts/shells/capacitor/NativeAutovoteBridge') as typeof nativeAutovoteModule,
            );
            scenarioLifecycle = jest.mocked(
                require('../../src/ts/core/settings/scenarioLifecycle') as typeof scenarioLifecycleModule,
            );
            effectiveEvents = jest.mocked(
                require('../../src/ts/core/services/effectiveEvents') as typeof effectiveEventsModule,
            );
        });

        test('reaches the native service first, then reads the fence again, and answers the epoch the fence holds', async () => {
            nativeAutovote.stopAll.mockResolvedValue({ durable: true, epoch: 4 });
            await expect(api.recordFullStop('stop-a', 1700)).resolves.toEqual({ success: true, epoch: 4 });
            expect(nativeAutovote.stopAll).toHaveBeenCalledWith('stop-a', 1700);
            // The native Stop wrote the fence behind the window's cache: it is read again before anyone reads it.
            expect(nativeAutovote.stopAll.mock.invocationCallOrder[0]).toBeLessThan(
                scenarioLifecycle.refreshStopFenceAsync.mock.invocationCallOrder[0],
            );
            expect(effectiveEvents.announceEffectiveChange).toHaveBeenCalledTimes(1);
            // The window's own record was not made: the native one is the Stop.
            expect(settings.recordFullStop).not.toHaveBeenCalled();
        });

        test('a Stop the native fence did not take is not saved, with its reason, and announces nothing', async () => {
            nativeAutovote.stopAll.mockResolvedValue({ durable: false, reason: 'unreadable' });
            await expect(api.recordFullStop('stop-a', 1700)).resolves.toEqual({
                success: false,
                error: 'unreadable',
            });
            expect(scenarioLifecycle.refreshStopFenceAsync).not.toHaveBeenCalled();
            expect(effectiveEvents.announceEffectiveChange).not.toHaveBeenCalled();
            expect(settings.recordFullStop).not.toHaveBeenCalled();
        });

        test('a native Stop that was saved stays a saved one when the window cannot read the fence again, and says so', async () => {
            nativeAutovote.stopAll.mockResolvedValue({ durable: true, epoch: 2 });
            scenarioLifecycle.refreshStopFenceAsync.mockResolvedValueOnce(false);
            await expect(api.recordFullStop('stop-a', 1700)).resolves.toEqual({ success: true, epoch: 2 });
            expect(log.warning).toHaveBeenCalledWith('The Stop fence could not be read again after the native Stop');
        });

        test("with no native plugin the window's own record is the Stop", async () => {
            nativeAutovote.stopAll.mockResolvedValue(null);
            await expect(api.recordFullStop('stop-a', 1700)).resolves.toEqual({ success: true, epoch: 9 });
            expect(settings.recordFullStop).toHaveBeenCalledWith('stop-a', 1700);
        });

        test('a call that is not a request id and a time never reaches the native side', async () => {
            await expect(api.recordFullStop(invalid<string>(5), 1)).resolves.toEqual({
                success: false,
                error: 'invalid-args',
            });
            await expect(api.recordFullStop('stop-a', invalid<number>('now'))).resolves.toEqual({
                success: false,
                error: 'invalid-args',
            });
            expect(nativeAutovote.stopAll).not.toHaveBeenCalled();
        });
    });

    describe('in-process pub/sub', () => {
        test('delivers to every subscriber, isolates a throwing one, and supports unsubscribe', () => {
            const bad = jest.fn(() => {
                throw new Error('listener bug');
            });
            const good = jest.fn();
            const unsubscribeBad = api.onUpdateChecking(bad);
            api.onUpdateChecking(good);

            bridge.emit('update-checking', 1);

            expect(bad).toHaveBeenCalledWith(1);
            expect(good).toHaveBeenCalledWith(1);
            expect(log.error).toHaveBeenCalledWith(
                'Capacitor bridge listener for update-checking threw',
                expect.any(Error),
            );

            unsubscribeBad();
            bridge.emit('update-checking', 2);
            expect(bad).toHaveBeenCalledTimes(1);
            expect(good).toHaveBeenLastCalledWith(2);
        });

        test('emitting on a channel nobody subscribed to is a no-op', () => {
            expect(() => bridge.emit('never-subscribed', {})).not.toThrow();
        });

        test('settings saves broadcast to onSettingsChanged subscribers', () => {
            const onChange = jest.fn();
            api.onSettingsChanged(onChange);

            // The write announcements reach this channel through the
            // installed platform's windows (capacitorPlatform), which emit
            // here; the pub/sub delivery is what the bridge owns.
            bridge.emit('settings-changed', { language: 'lv' });

            expect(onChange).toHaveBeenCalledWith({ language: 'lv' });
        });

        test('logger fan-out reaches onLogMessage subscribers', () => {
            const onLog = jest.fn();
            api.onLogMessage(onLog);

            g.sendLogToGUI!(invalid({ level: 'info', message: 'hi' }));

            expect(onLog).toHaveBeenCalledWith({ level: 'info', message: 'hi' });
        });
    });

    describe('update flow', () => {
        const available = {
            updateAvailable: true,
            version: '9.9.9',
            releaseNotes: 'notes',
            releaseDate: '2026-09-01',
            isPrerelease: false,
            downloadUrl: 'https://example.com/app.apk',
        };

        test('check-for-updates asks for the APK asset on the right channel and announces the update', async () => {
            updateChecker.checkForUpdates.mockResolvedValue(available);
            const onAvailable = jest.fn();
            api.onUpdateAvailable(onAvailable);

            const res = await api.checkForUpdates();

            expect(updateChecker.checkForUpdates).toHaveBeenCalledWith({
                currentVersion: pkg.version,
                isBetaChannel: pkg.version.includes('-'),
                assetSuffix: '.apk',
            });
            const updateInfo = {
                currentVersion: pkg.version,
                latestVersion: '9.9.9',
                releaseNotes: 'notes',
                releaseDate: '2026-09-01',
                isPrerelease: false,
                downloadUrl: 'https://example.com/app.apk',
            };
            expect(res).toEqual({ success: true, updateInfo });
            expect(onAvailable).toHaveBeenCalledWith(updateInfo);
        });

        test('on a dirty build the checker and the update info still carry the clean version', async () => {
            Object.assign(globalThis, { __GS_BUILD_SUFFIX__: '-dirty' });
            try {
                updateChecker.checkForUpdates.mockResolvedValue(available);
                const res = await api.checkForUpdates();
                expect(updateChecker.checkForUpdates).toHaveBeenCalledWith({
                    currentVersion: pkg.version,
                    isBetaChannel: pkg.version.includes('-'),
                    assetSuffix: '.apk',
                });
                expect(res).toMatchObject({ updateInfo: { currentVersion: pkg.version } });
            } finally {
                Reflect.deleteProperty(globalThis, '__GS_BUILD_SUFFIX__');
            }
        });

        test('a lite build (no bundled vision model) asks for the lite APK', async () => {
            mockHasBundledModel.mockResolvedValueOnce(false);
            updateChecker.checkForUpdates.mockResolvedValue(available);

            await api.checkForUpdates();

            expect(updateChecker.checkForUpdates).toHaveBeenCalledWith(
                expect.objectContaining({ assetSuffix: '-lite.apk' }),
            );
        });

        test('check-for-updates reports "not available" with the remote version, or our own when unknown', async () => {
            const onNotAvailable = jest.fn();
            api.onUpdateNotAvailable(onNotAvailable);

            updateChecker.checkForUpdates.mockResolvedValueOnce(invalid({ updateAvailable: false, version: '1.0.0' }));
            await expect(api.checkForUpdates()).resolves.toEqual({ success: true, updateInfo: null });
            expect(onNotAvailable).toHaveBeenLastCalledWith({ version: '1.0.0' });

            updateChecker.checkForUpdates.mockResolvedValueOnce(invalid({ updateAvailable: false, version: null }));
            await api.checkForUpdates();
            expect(onNotAvailable).toHaveBeenLastCalledWith({ version: pkg.version });
        });

        test('check-for-updates turns a thrown error into update-error with a browser fallback', async () => {
            updateChecker.checkForUpdates.mockRejectedValue(new Error('rate limited'));
            const onError = jest.fn();
            api.onUpdateError(onError);

            await expect(api.checkForUpdates()).resolves.toEqual({ success: false, error: 'rate limited' });
            expect(onError).toHaveBeenCalledWith({ message: 'rate limited' });
        });

        test('check-for-updates rejecting with null still reports the check failure', async () => {
            updateChecker.checkForUpdates.mockRejectedValue(null);
            const onError = jest.fn();
            api.onUpdateError(onError);

            await expect(api.checkForUpdates()).resolves.toEqual({
                success: false,
                error: 'Failed to check for updates',
            });
            expect(onError).toHaveBeenCalledWith({ message: 'Failed to check for updates' });
        });

        test('download-update without a prior check points the user at the releases page', async () => {
            await expect(api.downloadUpdate()).resolves.toEqual({
                success: false,
                error: 'No update info — run check-for-updates first',
                fallbackUrl: 'https://example.com/releases',
            });
            expect(installer.downloadAndInstall).not.toHaveBeenCalled();
        });

        test('download-update installs the cached APK, forwards progress and announces completion', async () => {
            updateChecker.checkForUpdates.mockResolvedValue(available);
            await api.checkForUpdates();
            installer.downloadAndInstall.mockImplementation(async ({ onProgress }) => {
                onProgress!({ percent: 50 });
                return { success: true, version: '9.9.9' };
            });
            const onProgress = jest.fn();
            const onDownloaded = jest.fn();
            api.onDownloadProgress(onProgress);
            api.onUpdateDownloaded(onDownloaded);

            const res = await api.downloadUpdate();

            expect(installer.downloadAndInstall).toHaveBeenCalledWith({
                downloadUrl: 'https://example.com/app.apk',
                version: '9.9.9',
                onProgress: expect.any(Function),
            });
            expect(onProgress).toHaveBeenCalledWith({ percent: 50 });
            expect(onDownloaded).toHaveBeenCalledWith(expect.objectContaining({ latestVersion: '9.9.9' }));
            expect(res).toEqual({ success: true, version: '9.9.9', fallbackUrl: 'https://example.com/releases' });
        });

        test('a failed install surfaces update-error and still returns the fallback url', async () => {
            updateChecker.checkForUpdates.mockResolvedValue(available);
            await api.checkForUpdates();
            installer.downloadAndInstall.mockResolvedValue({ success: false, error: 'No mechanism' });
            const onError = jest.fn();
            api.onUpdateError(onError);

            const res = await api.downloadUpdate();

            expect(onError).toHaveBeenCalledWith({ message: 'No mechanism' });
            expect(res).toEqual({ success: false, error: 'No mechanism', fallbackUrl: 'https://example.com/releases' });
        });

        test('a download the native updater refused carries its code in update-error', async () => {
            updateChecker.checkForUpdates.mockResolvedValue(available);
            await api.checkForUpdates();
            installer.downloadAndInstall.mockResolvedValue({ success: false, error: 'Refused', code: 'digest' });
            const onError = jest.fn();
            api.onUpdateError(onError);

            const res = await api.downloadUpdate();

            expect(onError).toHaveBeenCalledWith({ message: 'Refused', code: 'digest' });
            expect(res).toEqual({
                success: false,
                error: 'Refused',
                code: 'digest',
                fallbackUrl: 'https://example.com/releases',
            });
        });

        test('install-update, get-releases-url and can-auto-update return their fixed answers', async () => {
            await expect(api.installUpdate()).resolves.toMatchObject({ success: true, info: expect.any(String) });
            await expect(api.getReleasesUrl()).resolves.toEqual({
                success: true,
                url: 'https://example.com/releases',
            });
            await expect(api.canAutoUpdate()).resolves.toEqual({ success: true, canAutoUpdate: true });
        });
    });

    describe('login / logout hints', () => {
        test('login emits the login-success event', () => {
            const onLogin = jest.fn();
            bridge.subscribe('login-success', onLogin);

            api.login();

            expect(onLogin).toHaveBeenCalledTimes(1);
        });

        test('logout clears the token before emitting', async () => {
            const onLogout = jest.fn();
            bridge.subscribe('logout', onLogout);

            await api.logout();

            expect(auth.logout).toHaveBeenCalled();
            expect(onLogout).toHaveBeenCalledTimes(1);
        });

        test('logout still emits when clearing the token fails', async () => {
            const onLogout = jest.fn();
            bridge.subscribe('logout', onLogout);
            auth.logout.mockRejectedValue(new Error('prefs write failed'));

            await api.logout();

            expect(log.error).toHaveBeenCalledWith('Logout failed to clear token', expect.any(Error));
            expect(onLogout).toHaveBeenCalledTimes(1);
        });
    });

    describe('a logout the settings refused', () => {
        test('does not log anyone out: nothing is emitted, and the caller is told', async () => {
            const onLogout = jest.fn();
            bridge.subscribe('logout', onLogout);
            auth.logout.mockRejectedValue(new auth.LogoutNotSavedError());

            await expect(api.logout()).rejects.toBeInstanceOf(auth.LogoutNotSavedError);

            expect(log.error).toHaveBeenCalledWith('Logout failed to clear token', expect.any(Error));
            expect(onLogout).not.toHaveBeenCalled();
        });
    });

    describe('window controls', () => {
        let originalLocation: Location;
        let originalOpen: typeof globalThis.open;
        let originalCapacitor: CapacitorGlobals['Capacitor'];

        beforeEach(() => {
            originalLocation = globalThis.location;
            originalOpen = globalThis.open;
            originalCapacitor = g.Capacitor;
        });

        afterEach(() => {
            globalThis.location = originalLocation;
            globalThis.open = originalOpen;
            g.Capacitor = originalCapacitor;
        });

        test('reloadWindow reloads the WebView when possible and always resolves success', async () => {
            const reload = jest.fn();
            globalThis.location = invalid({ reload });
            await expect(api.reloadWindow()).resolves.toEqual({ success: true });
            expect(reload).toHaveBeenCalled();

            globalThis.location = invalid(undefined);
            await expect(api.reloadWindow()).resolves.toEqual({ success: true });
        });

        test('refreshMenu is a successful no-op on mobile', async () => {
            await expect(api.refreshMenu()).resolves.toEqual({ success: true });
        });

        test('isCapacitorNative: a global with a platform probe, never its result', () => {
            delete g.Capacitor;
            expect(bridge.isCapacitorNative()).toBe(false);
            // A Capacitor web target: the global is present, the probe is not.
            g.Capacitor = {};
            expect(bridge.isCapacitorNative()).toBe(false);
            g.Capacitor = { isNativePlatform: () => false };
            expect(bridge.isCapacitorNative()).toBe(true);
        });

        test('openExternalUrl refuses non-https schemes', async () => {
            globalThis.open = jest.fn();

            await expect(api.openExternalUrl('intent://evil')).resolves.toEqual({
                success: false,
                error: 'Only https:// URLs can be opened',
            });
            expect(globalThis.open).not.toHaveBeenCalled();
            expect(log.warning).toHaveBeenCalledWith('Refused openExternalUrl for non-https URL: intent://evil', null);
        });

        test('openExternalUrl prefers the native Browser plugin', async () => {
            const open = jest.fn().mockResolvedValue('opened');
            g.Capacitor = { Plugins: { Browser: { open } } };

            await expect(api.openExternalUrl('https://gurushots.com')).resolves.toBe('opened');
            expect(open).toHaveBeenCalledWith({ url: 'https://gurushots.com' });
        });

        test('openExternalUrl falls back to window.open when the plugin lookup throws', async () => {
            g.Capacitor = invalid({
                get Plugins() {
                    throw new Error('bridge not ready');
                },
            });
            globalThis.open = jest.fn();

            await expect(api.openExternalUrl('https://gurushots.com')).resolves.toEqual({ success: true });
            expect(globalThis.open).toHaveBeenCalledWith('https://gurushots.com', '_blank');
        });

        test('openExternalUrl still resolves when there is no way to open anything', async () => {
            g.Capacitor = undefined;
            globalThis.open = invalid(undefined);

            await expect(api.openExternalUrl('https://gurushots.com')).resolves.toEqual({ success: true });
        });
    });
});
