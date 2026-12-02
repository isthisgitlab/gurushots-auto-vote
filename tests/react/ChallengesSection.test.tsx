/**
 * ChallengesProvider (sorting + 60s auto-refresh gated on autovote) and the
 * ChallengesSection view on top of it. The data hook is mocked so each state
 * (loading / empty / error / list) can be driven directly; ChallengeCard is a
 * stub exposing the callbacks the section hands it.
 */

import { render, screen, fireEvent, act } from './helpers/test-utils';
import { render as bareRender } from '@testing-library/preact';
import { TranslationProvider } from '@/contexts/TranslationContext';
import { ChallengesProvider, useChallenges } from '@/contexts/ChallengesContext';
import { ChallengesSection } from '@/components/app/ChallengesSection';
import { ChallengesRefusedError, useActiveChallenges } from '@/api/useActiveChallenges';
import { mockApi, fireSettingsChanged } from './helpers/setup';
import { markPlatformKind } from '../../src/ts/core/platform/kind';
import { resetPlatformKind } from '../helpers/platformKind';
import type { ChallengeCard } from '@/components/app/ChallengeCard';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import { invalid } from '../helpers/invalid';

jest.mock('@/api/useActiveChallenges', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('@/api/useActiveChallenges')>('@/api/useActiveChallenges'),
    useActiveChallenges: jest.fn(),
}));

jest.mock('@/components/app/ChallengeCard', () => ({
    ChallengeCard: ({
        challenge,
        settingsVersion,
        passVersion,
        defaultCompact,
        compactActions,
        bankroll,
        onVoteComplete,
        onCurrencySpent,
        onSettingsClick,
    }: Parameters<typeof ChallengeCard>[0]) => (
        <div
            data-testid="card"
            data-id={challenge.id}
            data-settings-version={String(settingsVersion)}
            data-pass-version={String(passVersion)}
            data-compact={String(defaultCompact)}
            data-compact-actions={String(compactActions)}
            data-bankroll={String(bankroll)}
        >
            {challenge.title}
            <button onClick={onVoteComplete}>vote-{challenge.id}</button>
            <button onClick={onCurrencySpent}>spend-{challenge.id}</button>
            <button onClick={() => invalid<(challenge: Challenge) => void>(onSettingsClick)(challenge)}>
                settings-{challenge.id}
            </button>
        </div>
    ),
}));

const now = Math.floor(Date.now() / 1000);
const LATE = invalid<Challenge>({ id: 2, title: 'Late', close_time: now + 9000, start_time: now - 100 });
const EARLY = invalid<Challenge>({ id: 1, title: 'Early', close_time: now + 3000, start_time: now - 100 });

describe('ChallengesProvider + ChallengesSection', () => {
    let hookState: ReturnType<typeof useActiveChallenges>;
    type Refetch = ReturnType<typeof useActiveChallenges>['refetch'];
    let refetch: jest.MockedFunction<Refetch>;

    const setHook = (patch: Partial<typeof hookState>) => {
        hookState = { ...hookState, ...patch };
    };

    type SectionProps = Parameters<typeof ChallengesSection>[0];
    const renderSection = (
        props: Partial<SectionProps> = {},
        providerProps: Partial<Parameters<typeof ChallengesProvider>[0]> = {},
    ) =>
        render(
            <ChallengesProvider autovoteRunning={false} {...providerProps}>
                <ChallengesSection
                    isLoggedIn
                    timezone="UTC"
                    onChallengeSettingsClick={jest.fn()}
                    {...invalid<Partial<SectionProps> & Pick<SectionProps, 'autovoteRunning'>>(props)}
                />
            </ChallengesProvider>,
        );

    const settle = () =>
        act(async () => {
            for (let i = 0; i < 10; i++) await Promise.resolve();
        });

    beforeEach(() => {
        window.api = invalid(mockApi);
        refetch = jest.fn<ReturnType<Refetch>, Parameters<Refetch>>();
        hookState = { data: [LATE, EARLY], loading: false, error: null, refetch };
        jest.mocked(useActiveChallenges).mockImplementation(() => hookState);
        mockApi.getGlobalDefault.mockResolvedValue(false);
        mockApi.setGlobalDefault.mockResolvedValue(invalid(undefined));
        mockApi.voteAllChallengesManual.mockResolvedValue(invalid({ success: true }));
        mockApi.runVotingCycle.mockResolvedValue(invalid({ success: true }));
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    describe('ChallengesProvider', () => {
        let ctx: ReturnType<typeof useChallenges>;
        function Capture() {
            ctx = useChallenges();
            return null;
        }

        it('useChallenges throws outside the provider', () => {
            const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
            expect(() => bareRender(<Capture />)).toThrow('useChallenges must be used within a ChallengesProvider');
            spy.mockRestore();
        });

        it('sorts challenges by close time and forwards the running flag to the hook', () => {
            bareRender(
                <ChallengesProvider autovoteRunning>
                    <Capture />
                </ChallengesProvider>,
            );
            expect(useActiveChallenges).toHaveBeenCalledWith(true);
            expect(ctx.challenges.map((c) => c.id)).toEqual([1, 2]);
            expect(ctx.refetch).toBe(refetch);
        });

        it.each([[null], [[]]])('exposes an empty list for %p data', (data) => {
            setHook({ data: invalid(data) });
            bareRender(
                <ChallengesProvider>
                    <Capture />
                </ChallengesProvider>,
            );
            expect(ctx.challenges).toEqual([]);
        });

        it('auto-refreshes every 60s while stopped, pauses while running, clears on unmount', () => {
            jest.useFakeTimers();
            const view = bareRender(
                <ChallengesProvider autovoteRunning={false}>
                    <Capture />
                </ChallengesProvider>,
            );
            act(() => jest.advanceTimersByTime(60_000));
            expect(refetch).toHaveBeenCalledWith(true);
            expect(refetch).toHaveBeenCalledTimes(1);

            view.rerender(
                <ChallengesProvider autovoteRunning>
                    <Capture />
                </ChallengesProvider>,
            );
            act(() => jest.advanceTimersByTime(180_000));
            expect(refetch).toHaveBeenCalledTimes(1);

            view.rerender(
                <ChallengesProvider autovoteRunning={false}>
                    <Capture />
                </ChallengesProvider>,
            );
            act(() => jest.advanceTimersByTime(60_000));
            expect(refetch).toHaveBeenCalledTimes(2);

            view.unmount();
            act(() => jest.advanceTimersByTime(120_000));
            expect(refetch).toHaveBeenCalledTimes(2);
        });

        it('mounting already running never arms the interval', () => {
            jest.useFakeTimers();
            const view = bareRender(
                <ChallengesProvider autovoteRunning>
                    <Capture />
                </ChallengesProvider>,
            );
            act(() => jest.advanceTimersByTime(120_000));
            expect(refetch).not.toHaveBeenCalled();
            view.unmount();
        });
    });

    describe('ChallengesSection', () => {
        it('shows a spinner while the first load is pending', () => {
            setHook({ data: [], loading: true });
            renderSection();
            expect(screen.getByLabelText('common.loading')).toBeTruthy();
            expect(screen.queryByText('app.noActiveChallenges')).toBeNull();
        });

        it('shows the empty state for a logged-in user', () => {
            setHook({ data: [] });
            renderSection();
            expect(screen.getByText('app.noActiveChallenges')).toBeTruthy();
            expect(screen.queryByRole('alert')).toBeNull();
        });

        it('asks a logged-out user to log in, without a retry button on error', () => {
            setHook({ data: [], error: new Error('x') });
            renderSection({ isLoggedIn: false });
            expect(screen.getByText('app.pleaseLogin')).toBeTruthy();
            expect(screen.getByText('errors.fetchFailed')).toBeTruthy();
            expect(screen.queryByText('common.refresh')).toBeNull();
        });

        it.each(['errors.remoteUpdateComputer', 'errors.remoteRefused'] as const)(
            'shows the refusal %s as its translated key, with no empty-list text and a Refresh button',
            (key) => {
                setHook({ data: [], error: new ChallengesRefusedError(key) });
                renderSection();
                expect(screen.getByText(key)).toBeTruthy();
                expect(screen.queryByText('errors.fetchFailed')).toBeNull();
                expect(screen.queryByText('app.noActiveChallenges')).toBeNull();
                fireEvent.click(screen.getByText('common.refresh'));
                expect(refetch).toHaveBeenCalledWith();
            },
        );

        it('shows the fetch warning without claiming the list is empty', () => {
            setHook({ data: [], error: new Error('x') });
            renderSection();
            expect(screen.getByText('errors.fetchFailed')).toBeTruthy();
            expect(screen.queryByText('app.noActiveChallenges')).toBeNull();
        });

        it('shows any other error as a failed fetch, never its raw message', () => {
            setHook({ data: [], error: new Error('socket hang up') });
            renderSection();
            expect(screen.getByText('errors.fetchFailed')).toBeTruthy();
            expect(screen.queryByText('socket hang up')).toBeNull();
        });

        it('offers a retry after a failed fetch with no data', () => {
            setHook({ data: [], error: new Error('x') });
            renderSection();
            fireEvent.click(screen.getByText('common.refresh'));
            expect(refetch).toHaveBeenCalledWith();
        });

        it('renders sorted cards with the action bar, error banner and default bankroll', async () => {
            setHook({ error: new Error('stale') });
            renderSection();
            await settle();
            const cards = screen.getAllByTestId('card');
            expect(cards.map((c) => c.dataset.id)).toEqual(['1', '2']);
            expect(cards[0].dataset.bankroll).toBe('null');
            expect(cards[0].dataset.compact).toBe('false');
            expect(cards[0].dataset.compactActions).toBe('false');
            expect(screen.getByText('errors.fetchFailed')).toBeTruthy();
            expect(screen.getByText('app.voteAll')).toBeTruthy();
            const runButton = screen.getByRole('button', { name: 'app.run' });
            expect(runButton.title).toBe(screen.getByText('app.runHint').textContent);
            expect(mockApi.getGlobalDefault).toHaveBeenCalledWith('compactCards');
            expect(mockApi.getGlobalDefault).toHaveBeenCalledWith('compactCardActions');
        });

        it('hides the manual action buttons while autovote runs', () => {
            renderSection({ autovoteRunning: true });
            expect(screen.queryByText('app.voteAll')).toBeNull();
            expect(screen.queryByText('app.refresh')).toBeNull();
            expect(screen.getByText('app.compact')).toBeTruthy();
        });

        it('on the remote kind the compact toggle points at a visually hidden device hint', () => {
            markPlatformKind('remote');
            try {
                // The section reads no autovote state, and the shared wrapper's AutovoteProvider
                // refuses to mount on the remote kind without a pairing transport.
                bareRender(
                    <TranslationProvider>
                        <ChallengesProvider autovoteRunning={false}>
                            <ChallengesSection
                                isLoggedIn
                                autovoteRunning={false}
                                timezone="UTC"
                                onChallengeSettingsClick={jest.fn()}
                            />
                        </ChallengesProvider>
                    </TranslationProvider>,
                );
                const toggle = screen.getByText('app.compact').closest('button')!;
                expect(toggle.getAttribute('aria-describedby')).toBe('challenges-compact-device-hint');
                // The hint is not part of the accessible name: inside the button its text would be
                // announced with the name and then again through aria-describedby.
                expect(toggle.textContent).not.toContain('app.savedOnThisDevice');
                const hint = document.getElementById('challenges-compact-device-hint');
                expect(hint).not.toBeNull();
                expect(hint!.textContent).toBe('app.savedOnThisDevice');
                expect(hint!.className).toContain('sr-only');
                // A sibling of the button, not a child.
                expect(hint!.closest('button')).toBeNull();
            } finally {
                resetPlatformKind();
            }
        });

        it('off the remote kind the compact toggle carries no device hint', () => {
            renderSection();
            expect(screen.getByText('app.compact').closest('button')!.getAttribute('aria-describedby')).toBeNull();
            expect(document.getElementById('challenges-compact-device-hint')).toBeNull();
        });

        it('Refresh refetches with cleanup', () => {
            renderSection();
            fireEvent.click(screen.getByText('app.refresh'));
            expect(refetch).toHaveBeenCalledWith();
        });

        it('disables Refresh during a background load', () => {
            setHook({ loading: true });
            renderSection();
            expect(screen.getByText('app.refresh').closest('button')!.disabled).toBe(true);
        });

        it('Vote All and Run call IPC and refetch without cleanup on success', async () => {
            renderSection();
            await act(async () => {
                fireEvent.click(screen.getByText('app.voteAll'));
            });
            await settle();
            expect(mockApi.voteAllChallengesManual).toHaveBeenCalled();
            expect(refetch).toHaveBeenLastCalledWith(true);

            refetch.mockClear();
            await act(async () => {
                fireEvent.click(screen.getByText('app.run'));
            });
            await settle();
            expect(mockApi.runVotingCycle).toHaveBeenCalled();
            expect(refetch).toHaveBeenCalledWith(true);
        });

        it.each([
            ['Vote all', 'app.voteAll', 'voteAllChallengesManual'],
            ['Run', 'app.run', 'runVotingCycle'],
        ] as const)(
            'a failed %s shows a translated error below the button row until dismissed',
            async (_name, label, method) => {
                mockApi[method].mockResolvedValueOnce({ success: false, error: 'Failed to fetch challenges' });
                renderSection();
                await act(async () => {
                    fireEvent.click(screen.getByText(label));
                });
                await settle();
                const error = screen.getByText('errors.fetchChallengesFailed');
                expect(error.closest('[role="alert"]')).not.toBeNull();
                expect(refetch).not.toHaveBeenCalledWith(true);

                fireEvent.click(screen.getByRole('button', { name: 'errors.dismiss' }));
                expect(screen.queryByText('errors.fetchChallengesFailed')).toBeNull();
            },
        );

        it('passVersion counts autovote cycles plus manual passes', async () => {
            renderSection({ autovoteCycles: 3 });
            const pass = () => screen.getAllByTestId('card')[0].dataset.passVersion;
            expect(pass()).toBe('3');
            fireEvent.click(screen.getByText('vote-1'));
            expect(pass()).toBe('4');
            await act(async () => {
                fireEvent.click(screen.getByText('app.run'));
            });
            await settle();
            expect(pass()).toBe('5');
        });

        it('card callbacks refetch, refresh the bankroll and open settings', () => {
            const onBankrollChanged = jest.fn();
            const onChallengeSettingsClick = jest.fn();
            renderSection({ onBankrollChanged, onChallengeSettingsClick, bankroll: invalid({ coins: 5 }) });

            expect(screen.getAllByTestId('card')[0].dataset.bankroll).toBe('[object Object]');
            fireEvent.click(screen.getByText('vote-1'));
            expect(refetch).toHaveBeenLastCalledWith(true);
            fireEvent.click(screen.getByText('spend-1'));
            expect(refetch).toHaveBeenCalledTimes(2);
            expect(onBankrollChanged).toHaveBeenCalledTimes(1);
            fireEvent.click(screen.getByText('settings-2'));
            expect(onChallengeSettingsClick).toHaveBeenCalledWith(LATE);
        });

        it('a currency spend without a bankroll listener still refetches', () => {
            renderSection();
            fireEvent.click(screen.getByText('spend-1'));
            expect(refetch).toHaveBeenCalledWith(true);
        });

        describe('the effective card density', () => {
            const density = (compactCards: boolean | null, compactCardActions: boolean | null, revision: number) => ({
                compactCards,
                compactCardActions,
                revision,
            });

            it('shows what the host publishes over the saved default, and the saved one again on withdrawal, writing nothing', async () => {
                const view = renderSection({ effectiveDensity: density(true, true, 5) });
                await settle();
                const card = () => screen.getAllByTestId('card')[0];
                expect(card().dataset.compact).toBe('true');
                expect(card().dataset.compactActions).toBe('true');
                expect(screen.getByText('app.details')).toBeTruthy();

                // The withdrawal: the host publishes the saved values again.
                view.rerender(
                    <ChallengesProvider autovoteRunning={false}>
                        <ChallengesSection
                            isLoggedIn
                            timezone="UTC"
                            autovoteRunning={false}
                            onChallengeSettingsClick={jest.fn()}
                            effectiveDensity={density(false, false, 6)}
                        />
                    </ChallengesProvider>,
                );
                expect(card().dataset.compact).toBe('false');
                expect(card().dataset.compactActions).toBe('false');
                expect(mockApi.setGlobalDefault).not.toHaveBeenCalled();
                expect(mockApi.setSetting).not.toHaveBeenCalled();
            });

            it('falls back to the saved default for a value the host has not published, or has not published yet', async () => {
                mockApi.getGlobalDefault.mockResolvedValue(true);
                renderSection({ effectiveDensity: density(null, null, 5) });
                await settle();
                expect(screen.getAllByTestId('card')[0].dataset.compact).toBe('true');
                expect(screen.getAllByTestId('card')[0].dataset.compactActions).toBe('true');
            });

            it('re-reads every card when a new projection arrives, and not before one has', async () => {
                const view = renderSection();
                await settle();
                const first = screen.getAllByTestId('card')[0].dataset.settingsVersion;
                const rerender = (revision: number) =>
                    view.rerender(
                        <ChallengesProvider autovoteRunning={false}>
                            <ChallengesSection
                                isLoggedIn
                                timezone="UTC"
                                autovoteRunning={false}
                                onChallengeSettingsClick={jest.fn()}
                                effectiveDensity={density(false, false, revision)}
                            />
                        </ChallengesProvider>,
                    );
                rerender(1);
                const second = screen.getAllByTestId('card')[0].dataset.settingsVersion;
                expect(second).not.toBe(first);
                rerender(2);
                expect(screen.getAllByTestId('card')[0].dataset.settingsVersion).not.toBe(second);
            });

            it('the toggle writes the saved default, never the effective value', async () => {
                renderSection({ effectiveDensity: density(true, false, 5) });
                await settle();
                await act(async () => {
                    fireEvent.click(screen.getByText('app.details'));
                });
                expect(mockApi.setGlobalDefault).toHaveBeenCalledTimes(1);
                expect(mockApi.setGlobalDefault).toHaveBeenCalledWith('compactCards', false);
            });
        });

        it('toggles the global compact default and re-keys the cards', async () => {
            renderSection();
            await settle();
            await act(async () => {
                fireEvent.click(screen.getByText('app.compact'));
            });
            expect(mockApi.setGlobalDefault).toHaveBeenCalledWith('compactCards', true);
            expect(screen.getByText('app.details')).toBeTruthy();
            expect(screen.getAllByTestId('card')[0].dataset.compact).toBe('true');

            await act(async () => {
                fireEvent.click(screen.getByText('app.details'));
            });
            expect(mockApi.setGlobalDefault).toHaveBeenLastCalledWith('compactCards', false);
            expect(screen.getByText('app.compact')).toBeTruthy();
        });

        it('a refused write (false) leaves the toggle and cards unchanged and says so', async () => {
            mockApi.setGlobalDefault.mockResolvedValue(false);
            renderSection();
            await settle();
            const before = screen.getAllByTestId('card')[0].dataset.settingsVersion;
            await act(async () => {
                fireEvent.click(screen.getByText('app.compact'));
            });
            expect(screen.getByText('app.compact')).toBeTruthy();
            expect(screen.getAllByTestId('card')[0].dataset.compact).toBe('false');
            expect(screen.getAllByTestId('card')[0].dataset.settingsVersion).toBe(before);
            expect(screen.getByText('errors.compactToggleFailed').closest('[role="alert"]')).not.toBeNull();

            // A press that lands clears it.
            mockApi.setGlobalDefault.mockResolvedValue(true);
            await act(async () => {
                fireEvent.click(screen.getByText('app.compact'));
            });
            expect(screen.queryByText('errors.compactToggleFailed')).toBeNull();
            expect(screen.getByText('app.details')).toBeTruthy();
        });

        it('leaves the toggle unchanged when persisting the default fails', async () => {
            mockApi.setGlobalDefault.mockRejectedValue(new Error('io'));
            renderSection();
            await settle();
            await act(async () => {
                fireEvent.click(screen.getByText('app.compact'));
            });
            expect(screen.getByText('app.compact')).toBeTruthy();
            expect(screen.getByText('errors.compactToggleFailed').closest('[role="alert"]')).not.toBeNull();
        });

        it('starts compact when the stored default is on, and resyncs on settings-changed', async () => {
            mockApi.getGlobalDefault.mockResolvedValue(true);
            renderSection();
            await settle();
            expect(screen.getByText('app.details')).toBeTruthy();

            mockApi.getGlobalDefault.mockResolvedValue(false);
            await act(async () => {
                fireSettingsChanged();
            });
            await settle();
            expect(screen.getByText('app.compact')).toBeTruthy();
            // compactCards + compactCardActions, read once on mount and once per change.
            expect(mockApi.getGlobalDefault).toHaveBeenCalledTimes(4);
        });

        it('re-reads card settings in place on settings-changed instead of remounting the cards', async () => {
            renderSection();
            await settle();
            const before = screen.getAllByTestId('card');
            expect(before.map((c) => c.dataset.settingsVersion)).toEqual(['0', '0']);

            await act(async () => {
                fireSettingsChanged();
            });
            await settle();

            const after = screen.getAllByTestId('card');
            // Same DOM nodes: an in-flight card action keeps its busy state.
            expect(after[0]).toBe(before[0]);
            expect(after[1]).toBe(before[1]);
            expect(after.map((c) => c.dataset.settingsVersion)).toEqual(['1', '1']);
        });

        it('passes the compactCardActions setting to every card and resyncs it on settings-changed', async () => {
            mockApi.getGlobalDefault.mockImplementation(async (key) => key === 'compactCardActions');
            renderSection();
            await settle();
            expect(screen.getAllByTestId('card').map((c) => c.dataset.compactActions)).toEqual(['true', 'true']);
            // Only the actions switch is on — the cards themselves stay detailed.
            expect(screen.getAllByTestId('card')[0].dataset.compact).toBe('false');

            mockApi.getGlobalDefault.mockResolvedValue(false);
            await act(async () => {
                fireSettingsChanged();
            });
            await settle();
            expect(screen.getAllByTestId('card')[0].dataset.compactActions).toBe('false');
        });

        it('falls back to detailed cards when reading the default fails', async () => {
            mockApi.getGlobalDefault.mockRejectedValue(new Error('io'));
            renderSection();
            await settle();
            expect(screen.getByText('app.compact')).toBeTruthy();
        });

        it('unsubscribes from settings-changed on unmount', () => {
            const view = renderSection();
            const off = mockApi.onSettingsChanged.mock.results[0].value as jest.Mock<void, []>;
            view.unmount();
            expect(off).toHaveBeenCalledTimes(1);
        });

        it('works on a host without settings-change events', () => {
            const saved = mockApi.onSettingsChanged;
            delete invalid<Partial<typeof mockApi>>(mockApi).onSettingsChanged;
            try {
                const view = renderSection();
                expect(screen.getAllByTestId('card')).toHaveLength(2);
                expect(() => view.unmount()).not.toThrow();
            } finally {
                mockApi.onSettingsChanged = saved;
            }
        });
    });
});
