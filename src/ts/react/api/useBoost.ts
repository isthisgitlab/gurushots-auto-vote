import { getRendererApi } from './ipc';
import { useNamedIpcAction } from './useAsyncIpcAction';

// The apply-boost-to-entry handler takes (challengeId, imageId) only.
const applyBoostIpc = (challengeId: string | number, imageId: string) =>
    getRendererApi().applyBoost(challengeId, imageId);

/**
 * Hook for boost operations via IPC.
 * Returns { applyBoost, loading, error, clearError }.
 */
export const useBoost = () => useNamedIpcAction('applyBoost', applyBoostIpc);
