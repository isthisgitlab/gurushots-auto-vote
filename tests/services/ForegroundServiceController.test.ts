/**
 * ForegroundServiceController is a thin wrapper around the Android foreground-
 * service plugin — it owns ONLY the persistent "auto-vote running" notification.
 * These tests cover the Capacitor-global guard (no-op off Capacitor), the
 * permission check/request branches, and the success / throw-swallowing paths
 * of start/update/stop, without a device. The plugin module is mocked; the
 * guard flips through the globalThis.Capacitor the module reads.
 */

import type * as ForegroundServiceControllerModule from '../../src/ts/shells/capacitor/ForegroundServiceController';
import type * as HostsModule from '../../src/ts/shells/capacitor/bridge/capacitorBackgroundHost';
import type { AutoVoteBackgroundPlugin, CapacitorGlobals } from '../../src/ts/core/types/capacitor';
import type { CreateNotificationChannelOptions } from '@capawesome-team/capacitor-android-foreground-service';
import { invalid } from '../helpers/invalid';

const mockFsPlugin = {
    checkPermissions: jest.fn(),
    requestPermissions: jest.fn(),
    createNotificationChannel: jest.fn<Promise<void>, [CreateNotificationChannelOptions]>(),
    startForegroundService: jest.fn(),
    updateForegroundService: jest.fn(),
    stopForegroundService: jest.fn(),
};

jest.mock('@capawesome-team/capacitor-android-foreground-service', () => ({ ForegroundService: mockFsPlugin }));

const g = globalThis as CapacitorGlobals;

describe('ForegroundServiceController', () => {
    let controller: typeof ForegroundServiceControllerModule;

    beforeEach(() => {
        jest.resetModules();
        // On the native platform by default; individual tests override as needed.
        g.Capacitor = { isNativePlatform: () => true };
        // Happy defaults; individual tests override as needed.
        mockFsPlugin.checkPermissions.mockResolvedValue({ display: 'granted' });
        mockFsPlugin.requestPermissions.mockResolvedValue({ display: 'granted' });
        mockFsPlugin.createNotificationChannel.mockResolvedValue(undefined);
        mockFsPlugin.startForegroundService.mockResolvedValue(undefined);
        mockFsPlugin.updateForegroundService.mockResolvedValue(undefined);
        mockFsPlugin.stopForegroundService.mockResolvedValue(undefined);
        controller = require('../../src/ts/shells/capacitor/ForegroundServiceController') as typeof controller;
    });

    afterEach(() => {
        delete g.Capacitor;
    });

    describe('when not running on Capacitor (no-op)', () => {
        beforeEach(() => {
            delete g.Capacitor;
            controller =
                require('../../src/ts/shells/capacitor/ForegroundServiceController') as typeof ForegroundServiceControllerModule;
        });

        test('start resolves false and never touches the plugin', async () => {
            await expect(controller.start()).resolves.toBe(false);
            expect(mockFsPlugin.createNotificationChannel).not.toHaveBeenCalled();
            expect(mockFsPlugin.startForegroundService).not.toHaveBeenCalled();
        });

        test('requestPermissions returns granted without calling the plugin', async () => {
            await expect(controller.requestPermissions()).resolves.toEqual({ display: 'granted' });
            expect(mockFsPlugin.checkPermissions).not.toHaveBeenCalled();
        });

        test('update and stop are silent no-ops', async () => {
            await expect(controller.update({ body: 'x' })).resolves.toBeUndefined();
            await expect(controller.stop()).resolves.toBeUndefined();
            expect(mockFsPlugin.updateForegroundService).not.toHaveBeenCalled();
            expect(mockFsPlugin.stopForegroundService).not.toHaveBeenCalled();
        });
    });

    test('requestPermissions short-circuits when display is already granted', async () => {
        mockFsPlugin.checkPermissions.mockResolvedValue({ display: 'granted' });
        const res = await controller.requestPermissions();
        expect(res).toEqual({ display: 'granted' });
        expect(mockFsPlugin.requestPermissions).not.toHaveBeenCalled();
    });

    test('requestPermissions requests when not yet granted', async () => {
        mockFsPlugin.checkPermissions.mockResolvedValue({ display: 'prompt' });
        mockFsPlugin.requestPermissions.mockResolvedValue({ display: 'granted' });
        const res = await controller.requestPermissions();
        expect(mockFsPlugin.requestPermissions).toHaveBeenCalled();
        expect(res).toEqual({ display: 'granted' });
    });

    test('requestPermissions returns denied when the plugin throws', async () => {
        mockFsPlugin.checkPermissions.mockRejectedValue(new Error('no perms'));
        await expect(controller.requestPermissions()).resolves.toEqual({ display: 'denied' });
    });

    test('start creates its notification channel before starting the service', async () => {
        mockFsPlugin.createNotificationChannel.mockImplementationOnce(async () => {
            expect(mockFsPlugin.startForegroundService).not.toHaveBeenCalled();
        });
        const ok = await controller.start({ title: 'T', body: 'B' });
        expect(ok).toBe(true);
        expect(mockFsPlugin.createNotificationChannel).toHaveBeenCalledWith({
            id: 'autovote-fallback',
            name: 'GuruShots Auto Vote',
            importance: 2,
        });
        expect(mockFsPlugin.startForegroundService).toHaveBeenCalledWith(
            expect.objectContaining({
                title: 'T',
                body: 'B',
                smallIcon: 'ic_launcher_foreground',
                notificationChannelId: 'autovote-fallback',
            }),
        );
    });

    test('start returns false when the notification channel cannot be created', async () => {
        mockFsPlugin.createNotificationChannel.mockRejectedValue(new Error('channel failed'));
        await expect(controller.start()).resolves.toBe(false);
        expect(mockFsPlugin.startForegroundService).not.toHaveBeenCalled();
        expect(mockFsPlugin.stopForegroundService).not.toHaveBeenCalled();
        await controller.update({ body: 'next cycle 3m' });
        expect(mockFsPlugin.updateForegroundService).not.toHaveBeenCalled();
    });

    test('start stops the fallback service after the native start rejects', async () => {
        mockFsPlugin.startForegroundService.mockRejectedValue(new Error('start failed'));
        await expect(controller.start()).resolves.toBe(false);
        expect(mockFsPlugin.stopForegroundService).toHaveBeenCalledTimes(1);
    });

    test('a rejected start does not stop the newer fallback run', async () => {
        const entered = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<void>();
        mockFsPlugin.startForegroundService.mockImplementationOnce(() => {
            entered.resolve();
            return finished.promise;
        });
        const oldStart = controller.start();
        await entered.promise;
        await expect(controller.start()).resolves.toBe(true);
        finished.reject(new Error('old start failed'));
        await expect(oldStart).resolves.toBe(false);
        expect(mockFsPlugin.stopForegroundService).not.toHaveBeenCalled();
        await controller.update({ body: 'new run' });
        expect(mockFsPlugin.updateForegroundService).toHaveBeenCalledTimes(1);
    });

    test('a rejected native start releases its wake lock while the next run prepares its channel', async () => {
        const nativeCalled = Promise.withResolvers<void>();
        const nativeStart = Promise.withResolvers<void>();
        const channelCalled = Promise.withResolvers<void>();
        const channel = Promise.withResolvers<void>();
        mockFsPlugin.startForegroundService.mockImplementationOnce(() => {
            nativeCalled.resolve();
            return nativeStart.promise;
        });
        const olderRun = controller.start();
        await nativeCalled.promise;
        mockFsPlugin.createNotificationChannel.mockImplementationOnce(() => {
            channelCalled.resolve();
            return channel.promise;
        });
        const newRun = controller.start();
        await channelCalled.promise;
        nativeStart.reject(new Error('Android refused the older start'));
        await expect(olderRun).resolves.toBe(false);
        expect(mockFsPlugin.stopForegroundService).toHaveBeenCalledTimes(1);
        channel.resolve();
        await expect(newRun).resolves.toBe(true);
    });

    test.each([
        ['createNotificationChannel', 0],
        ['startForegroundService', 1],
    ] as const)('stop invalidates a start waiting for %s', async (step, startCalls) => {
        const entered = Promise.withResolvers<void>();
        const finished = Promise.withResolvers<void>();
        mockFsPlugin[step].mockImplementationOnce(() => {
            entered.resolve();
            return finished.promise;
        });
        const started = controller.start();
        await entered.promise;
        await controller.stop();
        expect(mockFsPlugin.stopForegroundService).toHaveBeenCalledTimes(1);
        finished.resolve();
        await expect(started).resolves.toBe(false);
        expect(mockFsPlugin.startForegroundService).toHaveBeenCalledTimes(startCalls);
        expect(mockFsPlugin.stopForegroundService).toHaveBeenCalledTimes(1);
        await controller.update({ body: 'after stop' });
        expect(mockFsPlugin.updateForegroundService).not.toHaveBeenCalled();
    });

    test('update is a no-op when body is missing', async () => {
        await controller.start();
        await controller.update({ title: 'T' });
        expect(mockFsPlugin.updateForegroundService).not.toHaveBeenCalled();
    });

    test('update forwards only while the fallback service is running', async () => {
        await controller.update({ body: 'before start' });
        expect(mockFsPlugin.updateForegroundService).not.toHaveBeenCalled();
        await controller.start();
        await controller.update({ body: 'next cycle 3m' });
        expect(mockFsPlugin.updateForegroundService).toHaveBeenCalledWith(
            expect.objectContaining({
                body: 'next cycle 3m',
                notificationChannelId: 'autovote-fallback',
                silent: true,
            }),
        );
        await controller.stop();
        await controller.update({ body: 'after stop' });
        expect(mockFsPlugin.updateForegroundService).toHaveBeenCalledTimes(1);
    });

    test('update swallows a plugin throw (service not running yet)', async () => {
        await controller.start();
        mockFsPlugin.updateForegroundService.mockRejectedValue(new Error('not running'));
        await expect(controller.update({ body: 'x' })).resolves.toBeUndefined();
    });

    test('stop calls the plugin and swallows throws', async () => {
        await controller.stop();
        expect(mockFsPlugin.stopForegroundService).toHaveBeenCalled();

        mockFsPlugin.stopForegroundService.mockRejectedValue(new Error('stop failed'));
        await expect(controller.stop()).resolves.toBeUndefined();
    });

    test.each([true, false])(
        'the background host routes notifications with native availability %s',
        async (available) => {
            const nativeStart = jest.fn().mockResolvedValue({ running: true });
            const nativeStop = jest.fn().mockResolvedValue({ running: false });
            if (available) {
                g.Capacitor = {
                    isNativePlatform: () => true,
                    Plugins: {
                        AutoVoteBackground: invalid<AutoVoteBackgroundPlugin>({ start: nativeStart, stop: nativeStop }),
                    },
                };
            }
            const { capacitorBackgroundHost } =
                require('../../src/ts/shells/capacitor/bridge/capacitorBackgroundHost') as typeof HostsModule;
            await capacitorBackgroundHost.start('Preparing');
            await capacitorBackgroundHost.update('Title', 'Next cycle');
            await capacitorBackgroundHost.stop();
            expect(nativeStart).toHaveBeenCalledTimes(available ? 1 : 0);
            expect(nativeStop).toHaveBeenCalledTimes(available ? 1 : 0);
            expect(mockFsPlugin.startForegroundService).toHaveBeenCalledTimes(available ? 0 : 1);
            expect(mockFsPlugin.updateForegroundService).toHaveBeenCalledTimes(available ? 0 : 1);
            expect(mockFsPlugin.stopForegroundService).toHaveBeenCalledTimes(available ? 0 : 1);
        },
    );

    test('degrades to a no-op (and logs) when the plugin module cannot be loaded', async () => {
        jest.resetModules();
        jest.doMock('@capawesome-team/capacitor-android-foreground-service', () => {
            throw new Error('native module missing');
        });
        const warning = jest.fn();
        jest.mocked(
            require('../../src/ts/core/logger') as typeof import('../../src/ts/core/logger'),
        ).withCategory.mockReturnValueOnce(invalid({ warning }));
        g.Capacitor = { isNativePlatform: () => true };
        try {
            const isolated =
                require('../../src/ts/shells/capacitor/ForegroundServiceController') as typeof ForegroundServiceControllerModule;

            await expect(isolated.start()).resolves.toBe(false);
            expect(mockFsPlugin.startForegroundService).not.toHaveBeenCalled();
            expect(warning).toHaveBeenCalledWith('ForegroundService plugin unavailable', 'native module missing');
        } finally {
            // Restore the file-level plugin mock for whichever test runs next.
            jest.doMock('@capawesome-team/capacitor-android-foreground-service', () => ({
                ForegroundService: mockFsPlugin,
            }));
        }
    });
});
