import { getRendererApi } from './ipc';
import { useCallback, useEffect } from 'react';
import { useIpcQuery } from './useIpcQuery';

import type { WindowApi } from '../../core/types/ipc';

/**
 * The auto-claim status the handler reports on success.
 */
export type AutoClaimStatus = Extract<Awaited<ReturnType<WindowApi['getAutoClaimStatus']>>, { success: true }>;

// Refresh when the voting timer is armed/cleared, including after failed cycles:
// claiming may have run even when the voting step failed.
/**
 * @param nextRunAt - refetch key: the armed voting timer
 * @param running - refetch key: whether autovote runs
 */
export function useAutoClaimStatus(nextRunAt: number | null, running: boolean): AutoClaimStatus | null {
    const queryFn = useCallback(() => getRendererApi().getAutoClaimStatus(), []);
    const { data, error, refetch } = useIpcQuery(queryFn, { subscribe: true });

    useEffect(() => {
        void refetch();
    }, [nextRunAt, running, refetch]);

    return !error && data?.success ? data : null;
}
