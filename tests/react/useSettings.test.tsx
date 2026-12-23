/**
 * The settings IPC hooks: useSettings (optimistic update + error refetch),
 * useEnvironmentInfo (optional garnish, tolerant of failure) and
 * useSettingsSchema (null-safe projection of the schema payload). All go
 * through the mocked window.api from helpers/setup.ts; per-test resolved
 * values use the *Once variants so nothing leaks between tests.
 */

import { renderHook, waitFor, act } from '@testing-library/preact';
import { useSettings, useEnvironmentInfo } from '@/api/useSettings';
import { useSettingsSchema } from '@/api/useSettingsSchema';
import { installRendererApi } from '@/api/ipc';
import { invalid } from '../helpers/invalid';

describe('useSettings', () => {
    test('uses the private bridge for reads, writes and subscription cleanup', async () => {
        const off = jest.fn();
        const getSettings = jest.fn().mockResolvedValue({ app: { theme: 'dark' } });
        const setSetting = jest.fn().mockResolvedValue(true);
        const onSettingsChanged = jest.fn().mockReturnValue(off);
        const cleanup = installRendererApi(invalid({ getSettings, setSetting, onSettingsChanged }));
        try {
            const { result, unmount } = renderHook(() => useSettings());
            await waitFor(() => expect(result.current.loading).toBe(false));
            expect(result.current.getSetting('theme')).toBe('dark');
            await act(async () => {
                await result.current.updateSetting('theme', 'light');
            });
            expect(setSetting).toHaveBeenCalledWith('theme', 'light');
            expect(onSettingsChanged).toHaveBeenCalledTimes(1);
            unmount();
            expect(off).toHaveBeenCalledTimes(1);
        } finally {
            cleanup();
        }
    });

    test('loads settings and exposes getSetting', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValueOnce(invalid({ app: { theme: 'dark' } }));
        const { result } = renderHook(() => useSettings());

        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.settings).toEqual({ app: { theme: 'dark' } });
        expect(result.current.getSetting('theme')).toBe('dark');
        expect(result.current.getSetting('missing')).toBeUndefined();
    });

    test('updateSetting persists over IPC and applies the value optimistically', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValueOnce(invalid({ app: { theme: 'dark', language: 'en' } }));
        const { result } = renderHook(() => useSettings());
        await waitFor(() => expect(result.current.loading).toBe(false));

        await act(async () => {
            await result.current.updateSetting('language', 'lv');
        });

        expect(window.api.setSetting).toHaveBeenCalledWith('language', 'lv');
        expect(result.current.settings).toEqual({ app: { theme: 'dark', language: 'lv' } });
    });

    test('updateSetting resolves true for a write that landed, even when the bridge answers nothing', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValueOnce(invalid({ app: { theme: 'dark' } }));
        const { result } = renderHook(() => useSettings());
        await waitFor(() => expect(result.current.loading).toBe(false));

        let landed;
        await act(async () => {
            landed = await result.current.updateSetting('theme', 'light');
        });
        expect(landed).toBe(true);
    });

    test('a write the handler refuses (false) resolves false: no optimistic update, no throw, no refetch', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValueOnce(invalid({ app: { theme: 'dark' } }));
        jest.mocked(window.api.setSetting).mockResolvedValueOnce(false);
        const { result } = renderHook(() => useSettings());
        await waitFor(() => expect(result.current.loading).toBe(false));

        let landed;
        await act(async () => {
            landed = await result.current.updateSetting('theme', 'light');
        });

        expect(landed).toBe(false);
        expect(result.current.settings).toEqual({ app: { theme: 'dark' } });
        expect(result.current.error).toBeNull();
        expect(window.api.getSettings).toHaveBeenCalledTimes(1);
    });

    test('with nothing loaded, getSetting is undefined and an update keeps settings null', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValueOnce(invalid(null));
        const { result } = renderHook(() => useSettings());
        await waitFor(() => expect(result.current.loading).toBe(false));

        expect(result.current.getSetting('theme')).toBeUndefined();
        await act(async () => {
            await result.current.updateSetting('theme', 'light');
        });
        expect(window.api.setSetting).toHaveBeenCalledWith('theme', 'light');
        expect(result.current.settings).toBeNull();
    });

    test('a failed write refetches the real state and rethrows', async () => {
        jest.mocked(window.api.getSettings)
            .mockResolvedValueOnce(invalid({ app: { theme: 'dark' } }))
            .mockResolvedValueOnce(invalid({ app: { theme: 'from-disk' } }));
        const failure = new Error('disk full');
        jest.mocked(window.api.setSetting).mockRejectedValueOnce(failure);
        const { result } = renderHook(() => useSettings());
        await waitFor(() => expect(result.current.loading).toBe(false));

        let thrown;
        await act(async () => {
            try {
                await result.current.updateSetting('theme', 'light');
            } catch (err) {
                thrown = err;
            }
        });

        expect(thrown).toBe(failure);
        expect(window.api.getSettings).toHaveBeenCalledTimes(2);
        // The refetch replaced the optimistic path with what is really on disk.
        expect(result.current.settings).toEqual({ app: { theme: 'from-disk' } });
    });
});

describe('useEnvironmentInfo', () => {
    test('exposes the environment payload once loaded', async () => {
        jest.mocked(window.api.getEnvironmentInfo).mockResolvedValueOnce(invalid({ platform: 'linux', dev: false }));
        const { result } = renderHook(() => useEnvironmentInfo());

        expect(result.current.loading).toBe(true);
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.envInfo).toEqual({ platform: 'linux', dev: false });
    });

    test('a failing IPC call leaves envInfo null and still stops loading', async () => {
        jest.mocked(window.api.getEnvironmentInfo).mockRejectedValueOnce(new Error('no ipc'));
        const { result } = renderHook(() => useEnvironmentInfo());

        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.envInfo).toBeNull();
    });
});

describe('useSettingsSchema', () => {
    test('loads once per opening and drops an older response after reopening', async () => {
        let resolveOld: (value: Awaited<ReturnType<typeof window.api.getSettingsSchema>>) => void = () => {};
        const old = new Promise<Awaited<ReturnType<typeof window.api.getSettingsSchema>>>((resolve) => {
            resolveOld = resolve;
        });
        const api = jest.mocked(window.api.getSettingsSchema);
        api.mockReset()
            .mockReturnValueOnce(old)
            .mockResolvedValueOnce(invalid({ schema: {}, defaults: { exposure: 42 } }));
        const { result, rerender } = renderHook(({ open }) => useSettingsSchema(open), {
            initialProps: { open: false },
        });
        expect(api).not.toHaveBeenCalled();
        rerender({ open: true });
        expect(api).toHaveBeenCalledTimes(1);
        rerender({ open: false });
        rerender({ open: true });
        await waitFor(() => expect(result.current.defaults).toEqual({ exposure: 42 }));
        expect(api).toHaveBeenCalledTimes(2);
        await act(async () => resolveOld(invalid({ schema: {}, defaults: { exposure: 5 } })));
        expect(result.current.defaults).toEqual({ exposure: 42 });
    });

    test('reopening waits for the new response after an external save', async () => {
        const api = jest.mocked(window.api.getSettingsSchema);
        api.mockReset().mockResolvedValueOnce(invalid({ schema: {}, defaults: { exposure: 5 } }));
        let resolveNew: (value: Awaited<ReturnType<typeof window.api.getSettingsSchema>>) => void = () => {};
        const next = new Promise<Awaited<ReturnType<typeof window.api.getSettingsSchema>>>((resolve) => {
            resolveNew = resolve;
        });
        api.mockReturnValueOnce(next);
        const { result, rerender } = renderHook(({ open }) => useSettingsSchema(open), {
            initialProps: { open: true },
        });
        await waitFor(() => expect(result.current.defaults).toEqual({ exposure: 5 }));
        rerender({ open: false });
        rerender({ open: true });
        expect(result.current.defaults).toBeNull();
        await act(async () => resolveNew(invalid({ schema: {}, defaults: { exposure: 42 } })));
        expect(result.current.defaults).toEqual({ exposure: 42 });
        expect(api).toHaveBeenCalledTimes(2);
    });

    test('projects every field of the schema payload', async () => {
        const payload = {
            schema: { exposure: { type: 'number' } },
            defaults: { exposure: 100 },
            groups: [{ id: 'general' }],
            tiers: [{ id: 'core' }],
            profileLimits: { maxProfiles: 5 },
        };
        jest.mocked(window.api.getSettingsSchema).mockResolvedValueOnce(invalid(payload));
        const { result } = renderHook(() => useSettingsSchema());

        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current).toMatchObject(payload);
        expect(result.current.error).toBeNull();
        expect(typeof result.current.refetch).toBe('function');
    });

    test('every field is null when the payload is missing', async () => {
        jest.mocked(window.api.getSettingsSchema).mockResolvedValueOnce(invalid(undefined));
        const { result } = renderHook(() => useSettingsSchema());

        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current).toMatchObject({
            schema: null,
            defaults: null,
            groups: null,
            tiers: null,
            profileLimits: null,
        });
    });
});
