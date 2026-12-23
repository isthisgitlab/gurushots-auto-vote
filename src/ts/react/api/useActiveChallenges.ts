import { getRendererApi } from './ipc';
import { useCallback, useRef } from 'react';
import { isPlainObject } from '../../core/plainObject';
import { useIpcQuery } from './useIpcQuery';
import { useRendererEnvironment } from '../contexts/RendererEnvironment';

import type { ActiveChallengesResponse, Challenge } from '../../core/types/gurushots';
import type { RendererSettings } from '../../core/types/settings';
import type { IpcQueryTools } from './useIpcQuery';

/**
 * The payload's identity for dedup against the previous one. The 60s
 * auto-refresh almost always returns the same content; replacing the array
 * reference anyway cascades re-renders + new useMemo sorted copy + new
 * ChallengeCard JSX through every consumer, which adds heap pressure over
 * long-running sessions. JSON.stringify can throw on circular refs / BigInts
 * in pathological API responses — `null` means "definitely changed", so a
 * single malformed payload does not freeze the refresh cycle.
 */
const payloadKey = (challenges: Challenge[]): string | null => {
    try {
        return JSON.stringify(challenges);
    } catch {
        return null;
    }
};

/** The translation keys of the two refusals the remote bridge answers a refused channel with (`errorKey`). */
export const REMOTE_REFUSAL_KEYS = ['errors.remoteUpdateComputer', 'errors.remoteRefused'] as const;

export type RemoteRefusalKey = (typeof REMOTE_REFUSAL_KEYS)[number];

const isRefusalKey = (value: unknown): value is RemoteRefusalKey => REMOTE_REFUSAL_KEYS.some((key) => key === value);

/** A bridge refusal (`{ success: false, errorKey }`): only a key the bridge sets counts, so a handler's raw `error` text never reaches the user. */
const isRefusal = (value: unknown): value is { success: false; errorKey: RemoteRefusalKey } =>
    isPlainObject(value) && value.success === false && isRefusalKey(value.errorKey);

/** The error a refusal sets: it carries the translation key (also its message), so the UI shows the text in the current language. */
export class ChallengesRefusedError extends Error {
    readonly key: RemoteRefusalKey;

    constructor(key: RemoteRefusalKey) {
        super(key);
        this.key = key;
    }
}

/**
 * Prunes stale per-challenge data against the challenges now on screen:
 * stale challenge settings only while autovote is stopped, stale metadata on
 * every call. A prune-unsafe read (the boundary dropped elements that could
 * not carry an identity) prunes nothing: absence from this list is not "gone".
 */
const cleanupStale = async (challenges: Challenge[], autovoteRunning: boolean, pruneUnsafe: boolean): Promise<void> => {
    if (challenges.length === 0 || pruneUnsafe) return;
    const activeChallengeIds = challenges.map((c) => c.id.toString());
    if (!autovoteRunning) {
        await getRendererApi().cleanupStaleChallengeSetting(activeChallengeIds);
    }
    await getRendererApi().cleanupStaleMetadata(activeChallengeIds);
};

/**
 * Hook for fetching active challenges via IPC.
 *
 * Built on the shared useIpcQuery envelope with its extra behaviors
 * layered on through the options:
 *   - singleFlight: two refetches racing each other can resolve out of
 *     order and leave lastKeyRef matching the wrong payload — the first
 *     caller wins; subsequent callers fold in at the next interval tick
 *     or user action.
 *   - showLoading: the 60s auto-refresh path passes skipCleanup=true;
 *     spinning `loading` true→false there busts the ChallengesContext
 *     value memo every interval even when the payload is unchanged.
 *   - clearErrorOnStart:false + apply(): a valid response clears any
 *     prior transient error mid-way (not at the top of refetch) so a
 *     repeatedly-failing 60s background refresh doesn't clear-then-
 *     re-raise the banner on every tick.
 *
 * A transient network/5xx failure that outlived the api-client's retries is a
 * fetch failure, not an empty challenge list: it sets the 'fetch_failed' error
 * (the UI's "retrying" banner) and keeps the last-known challenges on screen.
 * getActiveChallenges always resolves a list shape, so the `fetchFailed` marker
 * is what tells the two apart; the null check guards a genuinely absent response.
 * A bridge refusal (`success: false` with an `errorKey`, e.g. the remote bridge's "update the app on
 * your computer") sets an error carrying that key instead of reading as an empty list.
 *
 * @param autovoteRunning - whether the autovote loop is
 *   currently running; stale challenge settings are not pruned while it is
 *   (stale metadata still is). Threaded down as a prop from
 *   ChallengesProvider — no window.* side-channel.
 */
export function useActiveChallenges(autovoteRunning: boolean = false): {
    data: Challenge[];
    loading: boolean;
    error: Error | null;
    refetch: (skipCleanup?: boolean) => Promise<void>;
} {
    const lastKeyRef = useRef<string | null>(null);
    const isAccountReady = useRendererEnvironment()?.isAccountReady;

    // Ref mirror so the async apply() below reads the current flag at
    // cleanup time (post-await) instead of the value captured when the
    // refetch started.
    const autovoteRunningRef = useRef(autovoteRunning);
    autovoteRunningRef.current = autovoteRunning;

    const queryFn = useCallback(async () => {
        const settings = await getRendererApi().getSettings();
        const result = await getRendererApi().getActiveChallenges();
        return { settings, result };
    }, []);

    const apply = useCallback(
        async (
            { settings, result }: { settings: RendererSettings; result: ActiveChallengesResponse },
            { setData, setError }: IpcQueryTools<Challenge[], Error>,
            skipCleanup: boolean = false,
        ) => {
            // A refusal is no list: the user sees its text (translated from the bridge's key), and the last-known
            // challenges stay as they are.
            if (isRefusal(result)) {
                setError(new ChallengesRefusedError(result.errorKey));
                return;
            }

            if ((isAccountReady?.() ?? settings.hasToken) && (result == null || result.fetchFailed)) {
                setError(new Error('fetch_failed'));
                return;
            }

            // Reached a valid response — clear any prior transient error.
            setError(null);

            const challenges = result?.challenges || [];

            const key = payloadKey(challenges);
            if (key === null || key !== lastKeyRef.current) {
                lastKeyRef.current = key;
                setData(challenges);
            }

            if (!skipCleanup) await cleanupStale(challenges, autovoteRunningRef.current, result?.pruneUnsafe === true);
        },
        [isAccountReady],
    );

    const showLoading = useCallback((skipCleanup = false) => !skipCleanup, []);

    const { data, loading, error, refetch } = useIpcQuery(queryFn, {
        initialData: [] as Challenge[],
        // The bookmarklet serializes requests at its account lease. Queue a post-action
        // read there even if an earlier poll has not settled at the renderer.
        singleFlight: !isAccountReady,
        clearErrorOnStart: false,
        showLoading,
        apply,
    });

    return {
        data,
        loading,
        error,
        refetch,
    };
}
