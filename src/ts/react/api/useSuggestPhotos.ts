import { getRendererApi } from './ipc';
import { useNamedIpcAction } from './useAsyncIpcAction';

import type { LibraryUsage, PhotoSuggestionSource } from '../../core/types/photoPicker';

const suggestIpc = (
    challengeId: string | number,
    usage: LibraryUsage,
    exclude: string[],
    source?: PhotoSuggestionSource,
) =>
    source
        ? getRendererApi().suggestPhotos(challengeId, usage, exclude, source)
        : getRendererApi().suggestPhotos(challengeId, usage, exclude);

/**
 * Hook for ranking the library under the auto-submit rules via IPC; nothing is submitted.
 * Mirrors useFillChallenge: { suggest, loading, error, clearError }.
 */
export const useSuggestPhotos = () => useNamedIpcAction('suggest', suggestIpc);
