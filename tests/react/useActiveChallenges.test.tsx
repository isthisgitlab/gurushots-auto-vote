/**
 * useActiveChallenges — the fetch-failure handling that drives the transient
 * error banner. The api-client returns null after exhausting retries; with a
 * token present that's a failure (not an empty list), so the hook must surface
 * an error, keep the last-known challenges on screen, and clear the error on
 * the next success. Not-logged-in (no token) must NOT raise an error.
 */
import { renderHook, waitFor, act } from '@testing-library/preact';
import { ChallengesRefusedError, useActiveChallenges } from '@/api/useActiveChallenges';
import { RendererEnvironmentProvider } from '@/contexts/RendererEnvironment';
import { ChallengesProvider, useChallenges } from '@/contexts/ChallengesContext';
import type { ActiveChallengesResponse } from '../../src/ts/core/types/gurushots';
import type { ComponentChildren } from 'preact';
import { mockApi } from './helpers/setup';
import { invalid } from '../helpers/invalid';

describe('useActiveChallenges', () => {
    beforeEach(() => {
        window.api = invalid(mockApi);
        mockApi.getSettings.mockReset().mockResolvedValue(invalid({ hasToken: true }));
        mockApi.getActiveChallenges.mockReset().mockResolvedValue({ challenges: [] });
    });

    test('an idle bookmarklet poll refreshes the list and an action refetch survives overlap', async () => {
        jest.useFakeTimers();
        try {
            const surface = document.createElement('div');
            const environment = { surface, portal: surface, scroll: surface, isAccountReady: () => true };
            const wrapper = ({ children }: { children?: ComponentChildren }) => (
                <RendererEnvironmentProvider environment={environment}>
                    <ChallengesProvider autovoteRunning={false}>{children}</ChallengesProvider>
                </RendererEnvironmentProvider>
            );
            const response = (state: string) =>
                invalid<ActiveChallengesResponse>({
                    challenges: [{ id: 'one', close_time: 10, member: { turbo: { state } } }],
                    pruneUnsafe: true,
                });
            mockApi.getActiveChallenges
                .mockResolvedValueOnce(response('FREE'))
                .mockResolvedValueOnce(response('IN_PROGRESS'));
            const { result, unmount } = renderHook(useChallenges, { wrapper });
            const state = () => result.current.challenges[0]?.member?.turbo?.state;
            await waitFor(() => expect(state()).toBe('FREE'));

            await act(async () => jest.advanceTimersByTime(60_000));
            await waitFor(() => expect(state()).toBe('IN_PROGRESS'));

            const poll = Promise.withResolvers<ActiveChallengesResponse>();
            mockApi.getActiveChallenges.mockReturnValueOnce(poll.promise).mockResolvedValueOnce(response('WON'));
            await act(async () => jest.advanceTimersByTime(60_000));
            expect(mockApi.getActiveChallenges).toHaveBeenCalledTimes(3);
            await act(async () => {
                const afterEarnTurbo = result.current.refetch(true);
                poll.resolve(response('IN_PROGRESS'));
                await afterEarnTurbo;
            });
            expect(mockApi.getActiveChallenges).toHaveBeenCalledTimes(4);
            await waitFor(() => expect(state()).toBe('WON'));
            unmount();
        } finally {
            jest.useRealTimers();
        }
    });

    test('a null result with a token sets fetch_failed and preserves prior data', async () => {
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ challenges: [{ id: 1 }] }));

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.data).toEqual([{ id: 1 }]);
        expect(result.current.error).toBeNull();

        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid(null));
        await act(async () => {
            await result.current.refetch();
        });

        expect(result.current.error).not.toBeNull();
        expect(result.current.error!.message).toBe('fetch_failed');
        expect(result.current.data).toEqual([{ id: 1 }]); // last-known kept, not blanked
    });

    test('a fetchFailed result with a token sets fetch_failed and preserves prior data', async () => {
        // getActiveChallenges always resolves a list shape, so the `result == null` check the
        // test above covers could never actually fire for it — a real outage arrived here as
        // a plain empty list and rendered as "no active challenges", leaving the banner this
        // hook exists to drive permanently dead. The fetchFailed marker is what distinguishes
        // an outage from an account that genuinely has nothing active.
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ challenges: [{ id: 1 }] }));

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.data).toEqual([{ id: 1 }]);

        mockApi.getActiveChallenges.mockResolvedValueOnce({ challenges: [], fetchFailed: true });
        await act(async () => {
            await result.current.refetch();
        });

        expect(result.current.error?.message).toBe('fetch_failed');
        expect(result.current.data).toEqual([{ id: 1 }]); // last-known kept, not blanked
    });

    test.each(['errors.remoteUpdateComputer', 'errors.remoteRefused'] as const)(
        'a success:false answer with the errorKey %s sets a refusal carrying that key, keeps prior data and prunes nothing',
        async (errorKey) => {
            mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ challenges: [{ id: 1 }] }));

            const { result } = renderHook(() => useActiveChallenges());
            await waitFor(() => expect(result.current.loading).toBe(false));
            mockApi.cleanupStaleMetadata.mockClear();

            mockApi.getActiveChallenges.mockResolvedValueOnce(
                invalid({ success: false, error: 'Update the app on your computer to use this.', errorKey }),
            );
            await act(async () => {
                await result.current.refetch();
            });

            expect(result.current.error).toBeInstanceOf(ChallengesRefusedError);
            expect((result.current.error as ChallengesRefusedError).key).toBe(errorKey);
            expect(result.current.error?.message).toBe(errorKey);
            expect(result.current.data).toEqual([{ id: 1 }]);
            expect(mockApi.cleanupStaleMetadata).not.toHaveBeenCalled();
        },
    );

    test('a success:false answer with only a raw text, or an unknown errorKey, is no refusal: no error, no text', async () => {
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ success: false, error: 'raw English' }));
        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.error).toBeNull();

        mockApi.getActiveChallenges.mockResolvedValueOnce(
            invalid({ success: false, error: 'raw English', errorKey: 'errors.somethingElse' }),
        );
        await act(async () => {
            await result.current.refetch();
        });
        expect(result.current.error).toBeNull();
        expect(result.current.error).not.toBeInstanceOf(ChallengesRefusedError);
    });

    test('an answer that is not a refusal sets no error: success:true, or success:false without a text', async () => {
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ success: true, challenges: [{ id: 1 }] }));
        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));
        expect(result.current.error).toBeNull();
        expect(result.current.data).toEqual([{ id: 1 }]);

        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ success: false, challenges: [{ id: 2 }] }));
        await act(async () => {
            await result.current.refetch();
        });
        expect(result.current.error).toBeNull();
        expect(result.current.data).toEqual([{ id: 2 }]);
    });

    test('a genuinely empty list is not treated as a failure', async () => {
        // The other half of the distinction: having no active challenges is a valid state,
        // and must still clear the list rather than showing a stale one behind an error.
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ challenges: [{ id: 1 }] }));

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));

        mockApi.getActiveChallenges.mockResolvedValueOnce({ challenges: [] });
        await act(async () => {
            await result.current.refetch();
        });

        expect(result.current.error).toBeNull();
        expect(result.current.data).toEqual([]);
    });

    test('a fetchFailed result without a token does NOT raise an error', async () => {
        mockApi.getSettings.mockResolvedValue(invalid({ hasToken: false }));
        mockApi.getActiveChallenges.mockResolvedValue({ challenges: [], fetchFailed: true });

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));

        expect(result.current.error).toBeNull();
    });

    test('a fetch failure for a signed-in browser account is visible without an app token', async () => {
        mockApi.getSettings.mockResolvedValue(invalid({ hasToken: false }));
        mockApi.getActiveChallenges.mockResolvedValue({ challenges: [], fetchFailed: true });
        const surface = document.createElement('div');
        const portal = document.createElement('div');
        const environment = { surface, portal, scroll: surface, isAccountReady: () => true };
        const wrapper = ({ children }: { children?: ComponentChildren }) => (
            <RendererEnvironmentProvider environment={environment}>{children}</RendererEnvironmentProvider>
        );
        const { result } = renderHook(() => useActiveChallenges(), { wrapper });
        await waitFor(() => expect(result.current.error?.message).toBe('fetch_failed'));
    });

    test('a null result without a token does NOT raise an error', async () => {
        mockApi.getSettings.mockResolvedValue(invalid({ hasToken: false }));
        mockApi.getActiveChallenges.mockResolvedValue(invalid(null));

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));

        expect(result.current.error).toBeNull();
        expect(result.current.data).toEqual([]);
    });

    test('a prior error clears on the next successful fetch', async () => {
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid(null));

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.error).not.toBeNull());

        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ challenges: [{ id: 2 }] }));
        await act(async () => {
            await result.current.refetch();
        });

        expect(result.current.error).toBeNull();
        expect(result.current.data).toEqual([{ id: 2 }]);
    });

    test('a prune-unsafe result prunes nothing — the read dropped id-less rows', async () => {
        mockApi.cleanupStaleChallengeSetting.mockClear();
        mockApi.cleanupStaleMetadata.mockClear();
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ challenges: [{ id: 1 }], pruneUnsafe: true }));

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));

        expect(mockApi.cleanupStaleChallengeSetting).not.toHaveBeenCalled();
        expect(mockApi.cleanupStaleMetadata).not.toHaveBeenCalled();
    });

    test('a safe result prunes as usual', async () => {
        mockApi.cleanupStaleChallengeSetting.mockClear();
        mockApi.cleanupStaleMetadata.mockClear();
        mockApi.getActiveChallenges.mockResolvedValueOnce(invalid({ challenges: [{ id: 1 }] }));

        const { result } = renderHook(() => useActiveChallenges());
        await waitFor(() => expect(result.current.loading).toBe(false));

        expect(mockApi.cleanupStaleChallengeSetting).toHaveBeenCalledWith(['1']);
        expect(mockApi.cleanupStaleMetadata).toHaveBeenCalledWith(['1']);
    });
});
