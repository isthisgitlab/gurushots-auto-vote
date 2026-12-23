import { getRendererApi } from './ipc';
import { useCallback, useLayoutEffect } from 'react';
import { useIpcQuery } from './useIpcQuery';

import type { WindowApi } from '../../core/types/ipc';
import type { RendererSettings, SettingValueOf } from '../../core/types/settings';

export type EnvironmentInfo = Awaited<ReturnType<WindowApi['getEnvironmentInfo']>>;

const fetchSettings = () => getRendererApi().getSettings();
const fetchEnvironmentInfo = () => getRendererApi().getEnvironmentInfo();

/**
 * Hook for managing settings via IPC
 * Follows React Query-like pattern for consistent data fetching. `updateSetting`
 * resolves `false` when the handler refused the write (it answers `false` rather
 * than throwing), `true` once it landed; a throw is still a throw.
 */
export function useSettings({ enabled, latestOnly }: { enabled?: boolean; latestOnly?: boolean } = {}): {
    settings: RendererSettings | null;
    loading: boolean;
    error: Error | null;
    updateSetting: <K extends string>(key: K, value: SettingValueOf<K>) => Promise<boolean>;
    getSetting: (key: string) => unknown;
    refetch: () => Promise<void>;
} {
    const {
        data: settings,
        setData: setSettings,
        loading,
        error,
        setError,
        refetch,
    } = useIpcQuery(fetchSettings, { enabled, latestOnly, subscribe: true });
    useLayoutEffect(() => {
        if (enabled === false) setSettings(null);
    }, [enabled, setSettings]);

    const updateSetting = useCallback(
        async <K extends string>(key: K, value: SettingValueOf<K>) => {
            try {
                // `=== false`, not `!result`: only an explicit refusal fails the write.
                if ((await getRendererApi().setSetting(key, value)) === false) return false;
                // Optimistic update
                setSettings((prev) => (prev ? { ...prev, app: { ...prev.app, [key]: value } } : null));
                return true;
            } catch (err) {
                setError(err as Error);
                // Refetch to get actual state on error
                await refetch();
                throw err;
            }
        },
        [setSettings, setError, refetch],
    );

    const getSetting = useCallback(
        (key: string) => {
            return settings ? settings.app[key] : undefined;
        },
        [settings],
    );

    return {
        settings,
        loading,
        error,
        updateSetting,
        getSetting,
        refetch,
    };
}

/**
 * Hook for fetching environment info
 */
export function useEnvironmentInfo({ enabled = true }: { enabled?: boolean } = {}): {
    envInfo: EnvironmentInfo | null;
    loading: boolean;
} {
    const { data, error, loading } = useIpcQuery(fetchEnvironmentInfo, { enabled, latestOnly: true });
    return { envInfo: error ? null : data, loading };
}
