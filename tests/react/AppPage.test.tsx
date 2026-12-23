/**
 * Main App page (pages/App.tsx) — the shell that wires settings, challenges,
 * autovote and the modals together. Child sections/modals and the
 * challenge/autovote/update providers are stubbed so each stub records the
 * props App hands it; the tests then drive App's handlers through those props
 * (open/close modals, logout, welcome persistence, autovote toggle, joins) and
 * assert what App does. Settings flow through the real useSettings hook over
 * the window.api mock.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/preact';
import { DEFAULT_TIMEZONE } from '../../src/ts/core/settings/uiDefaults';
import { invalid } from '../helpers/invalid';
import { resetPlatformKind } from '../helpers/platformKind';
import { markPlatformKind } from '../../src/ts/core/platform/kind';
import { CURRENT_NOTICE_VERSION } from '../../src/ts/core/noticeVersion';
import { flag, gone, installEffectiveBus, settingsOf, text } from './helpers/effective';
import { RendererEnvironmentProvider } from '@/contexts/RendererEnvironment';

import type { ComponentChildren } from 'preact';
import type { RendererGlobals } from '../../src/ts/core/types/capacitor';
import type { WindowApi } from '../../src/ts/core/types/ipc';
import type { ExecutionMode } from '../../src/ts/core/autovote/state';
import type { StopResult } from '../../src/ts/core/autovote/runGate';
import type * as AppModule from '@/pages/App';
import type { ChallengesContextValue, ChallengesProvider } from '@/contexts/ChallengesContext';
import type { AutovoteProvider } from '@/contexts/AutovoteContext';
import type { UpdateProvider } from '@/contexts/UpdateContext';
import type { AutoVoteControls } from '@/components/app/AutoVoteControls';
import type { StatusHeader } from '@/components/app/StatusHeader';
import type { DiscoverSection } from '@/components/app/DiscoverSection';
import type { ChallengesSection } from '@/components/app/ChallengesSection';
import type { SettingsModal } from '@/components/app/SettingsModal';
import type { ChallengeSettingsModal } from '@/components/app/ChallengeSettingsModal';
import type { LogsModal } from '@/components/app/LogsModal';
import type { WelcomeModal } from '@/components/app/WelcomeModal';

/** The props App hands each stubbed child, as that child declares them. */
type StubProps = {
    ChallengesProvider: Parameters<typeof ChallengesProvider>[0];
    AutovoteProvider: Parameters<typeof AutovoteProvider>[0];
    UpdateProvider: Parameters<typeof UpdateProvider>[0];
    AutoVoteControls: Parameters<typeof AutoVoteControls>[0];
    StatusHeader: Parameters<typeof StatusHeader>[0];
    DiscoverSection: Parameters<typeof DiscoverSection>[0];
    ChallengesSection: Parameters<typeof ChallengesSection>[0];
    SettingsModal: Parameters<typeof SettingsModal>[0];
    ChallengeSettingsModal: Parameters<typeof ChallengeSettingsModal>[0];
    LogsModal: Parameters<typeof LogsModal>[0];
    // UpdateDialog takes no props.
    UpdateDialog: object;
    WelcomeModal: Parameters<typeof WelcomeModal>[0];
};

// Filled by each stub as App renders it; the tests read it after render.
const mockProps = invalid<StubProps>({});
const mockChallenges: ChallengesContextValue = {
    challenges: [],
    loading: false,
    error: null,
    refetch: jest.fn(),
};
const mockBankroll = { bankroll: { coins: 5 }, refetch: jest.fn() };
const mockAutovote = {
    running: false,
    executionMode: 'stopped' as ExecutionMode,
    lastStop: null as StopResult | null,
    startPending: false,
    status: 'idle',
    statusClass: 'x',
    error: null as string | null,
    lastRun: null,
    cycles: 0,
    nextRunAt: null as number | null,
    pendingStartAt: null as number | null,
    start: jest.fn(),
    stop: jest.fn(),
};

const mockStub =
    <K extends keyof StubProps>(name: K) =>
    (props: StubProps[K] & { children?: ComponentChildren }) => {
        mockProps[name] = props;
        return props.children ?? null;
    };

jest.mock('@/contexts/ChallengesContext', () => ({
    ChallengesProvider: mockStub('ChallengesProvider'),
    useChallenges: () => mockChallenges,
}));
jest.mock('@/contexts/AutovoteContext', () => ({
    AutovoteProvider: mockStub('AutovoteProvider'),
    useAutovote: () => mockAutovote,
}));
jest.mock('@/contexts/UpdateContext', () => ({ UpdateProvider: mockStub('UpdateProvider') }));
jest.mock('@/api/useBankroll', () => ({ useBankroll: () => mockBankroll }));
jest.mock('@/api/useAutoJoinActive', () => ({ useAutoJoinActive: () => ({ active: true }) }));
jest.mock('@/components/app/AutoVoteControls', () => ({ AutoVoteControls: mockStub('AutoVoteControls') }));
jest.mock('@/components/app/StatusHeader', () => ({ StatusHeader: mockStub('StatusHeader') }));
jest.mock('@/components/app/DiscoverSection', () => ({ DiscoverSection: mockStub('DiscoverSection') }));
jest.mock('@/components/app/ChallengesSection', () => ({ ChallengesSection: mockStub('ChallengesSection') }));
jest.mock('@/components/app/SettingsModal', () => ({ SettingsModal: mockStub('SettingsModal') }));
jest.mock('@/components/app/ChallengeSettingsModal', () => ({
    ChallengeSettingsModal: mockStub('ChallengeSettingsModal'),
}));
jest.mock('@/components/app/LogsModal', () => ({ LogsModal: mockStub('LogsModal') }));
jest.mock('@/components/app/UpdateDialog', () => ({ UpdateDialog: mockStub('UpdateDialog') }));
jest.mock('@/components/app/WelcomeModal', () => ({ WelcomeModal: mockStub('WelcomeModal') }));

// Default app renders pass the no-op background host to AutovoteProvider.
const mockNoopHost = { marker: 'noop-background-host' };
jest.mock('@/contexts/noopBackgroundHost', () => ({ noopBackgroundHost: mockNoopHost }));

let App: typeof AppModule.default;
let mountApp: typeof AppModule.mountApp;

const API_METHODS = ['getSettings', 'setSetting', 'logout', 'logError'] as const;

describe('App page', () => {
    let originals: Record<string, unknown>;

    beforeAll(async () => {
        ({ default: App, mountApp } = await import('@/pages/App'));
        await Promise.resolve();
    });

    beforeEach(() => {
        for (const k of Object.keys(mockProps)) delete (mockProps as Record<string, unknown>)[k];
        mockChallenges.challenges = [];
        mockChallenges.loading = false;
        mockChallenges.error = null;
        mockAutovote.running = false;
        mockAutovote.executionMode = 'stopped';
        mockAutovote.lastStop = null;
        mockAutovote.startPending = false;
        mockAutovote.pendingStartAt = null;
        mockAutovote.cycles = 0;
        originals = Object.fromEntries(API_METHODS.map((m) => [m, window.api[m]]));
        window.api.getSettings = jest.fn().mockResolvedValue({
            app: { onboardingCompleted: true, noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION },
        });
        window.api.setSetting = jest.fn().mockResolvedValue(undefined);
        (window.api as { logout: WindowApi['logout'] }).logout = jest.fn().mockResolvedValue(undefined);
        window.api.logError = jest.fn().mockResolvedValue(undefined);
    });

    afterEach(() => {
        Object.assign(window.api, originals);
        document.documentElement.removeAttribute('data-theme');
        document.body.innerHTML = '';
        resetPlatformKind();
        delete (globalThis as RendererGlobals).__capacitorBootstrap;
    });

    const renderReady = async () => {
        const utils = render(<App />);
        await waitFor(() => expect(screen.getByText('app.title')).toBeTruthy());
        return utils;
    };

    test('the navbar sits in the banner and the main landmark holds the page content, not the navbar', async () => {
        await renderReady();
        const banner = screen.getByRole('banner');
        const main = screen.getByRole('main', { name: 'app.mainContent' });
        expect(within(banner).getByText('app.title')).toBeTruthy();
        expect(within(main).queryByText('app.title')).toBeNull();
    });

    test('shows the loader until translations + settings are ready', async () => {
        render(<App />);
        expect(screen.getByText('common.loading')).toBeTruthy();
        await waitFor(() => expect(screen.getByText('app.title')).toBeTruthy());
    });

    test.each([true, false])('uses the embedded account check when readiness is %s', async (ready) => {
        jest.mocked(window.api.getSettings).mockResolvedValue(
            invalid({
                app: { onboardingCompleted: true, noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION },
                hasToken: !ready,
            }),
        );
        const surface = document.createElement('div');
        const portal = document.createElement('div');
        surface.append(portal);
        render(
            <RendererEnvironmentProvider
                environment={{ surface, portal, scroll: surface, isAccountReady: () => ready }}
            >
                <App />
            </RendererEnvironmentProvider>,
        );
        await waitFor(() => expect(mockProps.ChallengesSection.isLoggedIn).toBe(ready));
        expect(mockProps.DiscoverSection.isLoggedIn).toBe(ready);
    });

    test.each([true, false])('honors start confirmation: %s', async (confirmed) => {
        const surface = document.createElement('div');
        const portal = document.createElement('div');
        surface.append(portal);
        const confirmStart = jest.fn().mockResolvedValue(confirmed);
        render(
            <RendererEnvironmentProvider environment={{ surface, portal, scroll: surface, confirmStart }}>
                <App />
            </RendererEnvironmentProvider>,
        );
        await waitFor(() => expect(screen.getByText('app.title')).toBeTruthy());
        await act(async () => {
            await mockProps.AutoVoteControls.onStart();
        });
        expect(confirmStart).toHaveBeenCalledTimes(1);
        expect(mockAutovote.start).toHaveBeenCalledTimes(confirmed ? 1 : 0);
    });

    test('logged-in mock user: theme applied, props derived from settings', async () => {
        mockChallenges.challenges = invalid([{ id: 1, close_time: 1 }]);
        mockChallenges.error = new Error('fetch failed');
        jest.mocked(window.api.getSettings).mockResolvedValue(
            invalid({
                app: {
                    theme: 'dark',
                    mock: true,
                    timezone: 'Europe/Riga',
                    onboardingCompleted: true,
                    noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION,
                },
                hasToken: true,
            }),
        );
        await renderReady();
        expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
        expect(screen.getByText('app.mockMode')).toBeTruthy();
        expect(mockProps.ChallengesSection).toMatchObject({
            timezone: 'Europe/Riga',
            isLoggedIn: true,
            autovoteRunning: false,
            bankroll: { coins: 5 },
            onBankrollChanged: mockBankroll.refetch,
        });
        expect(mockProps.StatusHeader).toMatchObject({
            challenges: mockChallenges.challenges,
            running: false,
        });
        expect(mockProps.AutoVoteControls).toMatchObject({ autoJoinActive: true, executionMode: 'stopped' });
        expect(mockProps.DiscoverSection.isLoggedIn).toBe(true);
        expect(mockProps.WelcomeModal.isOpen).toBe(false);
        expect(mockProps.AutovoteProvider.onChallengesRefresh).toBe(mockChallenges.refetch);
    });

    test.each([
        ['loading', true, null, null],
        ['failed', false, new Error('fetch failed'), null],
        ['successfully empty', false, null, []],
    ])('passes the %s challenge result to the summary', async (_state, loading, error, expected) => {
        mockChallenges.loading = loading;
        mockChallenges.error = error;
        jest.mocked(window.api.getSettings).mockResolvedValue(
            invalid({
                app: { onboardingCompleted: true, noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION },
                hasToken: true,
            }),
        );

        await renderReady();
        expect(mockProps.StatusHeader.challenges).toEqual(expected);
    });

    test('empty settings fall back to defaults and leave the theme untouched', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValue(
            invalid({ app: { onboardingCompleted: true, noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION } }),
        );
        await renderReady();
        expect(document.documentElement.getAttribute('data-theme')).toBeNull();
        expect(screen.queryByText('app.mockMode')).toBeNull();
        expect(mockProps.ChallengesSection).toMatchObject({ timezone: DEFAULT_TIMEZONE, isLoggedIn: false });
    });

    test('first run opens the welcome once; closing persists onboardingCompleted', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValue(
            invalid({ app: { noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION } }),
        );
        await renderReady();
        await waitFor(() => expect(mockProps.WelcomeModal.isOpen).toBe(true));

        await act(async () => {
            await mockProps.WelcomeModal.onClose();
        });
        expect(window.api.setSetting).toHaveBeenCalledWith('onboardingCompleted', true);
        expect(mockProps.WelcomeModal.isOpen).toBe(false);
        expect(window.api.logError).not.toHaveBeenCalled();
    });

    test('the import report waits for the welcome, so that no two dialogs trap the focus, and shows once it is closed', async () => {
        jest.mocked(window.api.getSettings).mockResolvedValue(
            invalid({ app: { noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION } }),
        );
        const readReport = jest.mocked(window.api.getImportReport);
        const original = readReport.getMockImplementation();
        readReport.mockResolvedValue(
            invalid({
                success: true,
                report: {
                    at: '2026-10-16T09:00:00.000Z',
                    refsBlocked: ['rules[0].profile: "Gone"'],
                    acknowledged: false,
                },
            }),
        );
        await renderReady();
        await waitFor(() => expect(mockProps.WelcomeModal.isOpen).toBe(true));
        await waitFor(() => expect(window.api.getImportReport).toHaveBeenCalled());
        expect(screen.queryByRole('dialog', { name: 'notice.importReportTitle' })).toBeNull();

        await act(async () => {
            await mockProps.WelcomeModal.onClose();
        });

        expect(await screen.findByRole('dialog', { name: 'notice.importReportTitle' })).toBeTruthy();
        readReport.mockImplementation(original);
    });

    test("dismissing the outcome of a settings recovery, which took the notice away, moves focus to the page's main element", async () => {
        jest.mocked(window.api.getSettingsRecovery).mockResolvedValue(
            invalid({
                success: true,
                recovery: { code: 'settings-import-failed', path: '/data/settings.json', blocking: true },
            }),
        );
        jest.mocked(window.api.retrySettingsImport).mockResolvedValue({ success: true });
        await renderReady();
        await screen.findByRole('alert');
        jest.mocked(window.api.getSettingsRecovery).mockResolvedValue(invalid({ success: true, recovery: null }));
        fireEvent.click(screen.getByRole('button', { name: 'notice.recoveryRetry' }));
        const done = await screen.findByText('notice.recoveryRetryDone');
        await waitFor(() => expect(screen.queryByText('notice.recoveryImportWhat')).toBeNull());

        fireEvent.click(within(done.closest('.alert') as HTMLElement).getByRole('button', { name: 'errors.dismiss' }));

        // (The page made its main element focusable; the notice touched no markup of the page's.)
        // (Named, so that a screen reader announces where focus came to.)
        const main = screen.getByRole('main', { name: 'app.mainContent' });
        expect(document.activeElement).toBe(main);
        expect(main.getAttribute('tabindex')).toBe('-1');
    });

    test.each([
        [new Error('disk full'), 'Failed to persist onboardingCompleted: disk full'],
        [undefined, 'Failed to persist onboardingCompleted: undefined'],
    ])('a failed welcome persist is logged and does not reopen (%p)', async (err, logged) => {
        jest.mocked(window.api.getSettings).mockResolvedValue(
            invalid({ app: { noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION } }),
        );
        await renderReady();
        await waitFor(() => expect(mockProps.WelcomeModal.isOpen).toBe(true));
        jest.mocked(window.api.setSetting).mockRejectedValue(err);

        await act(async () => {
            await mockProps.WelcomeModal.onClose();
        });
        expect(window.api.logError).toHaveBeenCalledWith(logged);
        // The failed write refetched settings (still not onboarded) — ref-gated,
        // so the modal stays closed.
        await waitFor(() => expect(jest.mocked(window.api.getSettings).mock.calls.length).toBeGreaterThan(1));
        expect(mockProps.WelcomeModal.isOpen).toBe(false);
    });

    describe('the unofficial-app notice', () => {
        const upgradedWithAutoLogin = (noticeAcknowledgedVersion?: number) =>
            jest.mocked(window.api.getSettings).mockResolvedValue(
                invalid({
                    app: { stayLoggedIn: true, onboardingCompleted: true, noticeAcknowledgedVersion },
                    hasToken: true,
                }),
            );

        test('an upgrade with auto-login still shows it, once, and acknowledging persists the version', async () => {
            upgradedWithAutoLogin(CURRENT_NOTICE_VERSION - 1);
            const first = await renderReady();
            expect(screen.getByRole('dialog', { name: 'notice.title' })).toBeTruthy();
            expect(screen.getByText('notice.unofficial')).toBeTruthy();
            expect(screen.getByText('notice.updates')).toBeTruthy();
            // No close button, and Escape does not dismiss it: only the explicit button does.
            expect(screen.queryByLabelText('common.closeModal')).toBeNull();
            fireEvent.keyDown(document, { key: 'Escape' });
            expect(screen.getByRole('dialog', { name: 'notice.title' })).toBeTruthy();

            fireEvent.click(screen.getByRole('button', { name: 'notice.acknowledge' }));
            await waitFor(() => expect(screen.queryByRole('dialog', { name: 'notice.title' })).toBeNull());
            expect(window.api.setSetting).toHaveBeenCalledWith('noticeAcknowledgedVersion', CURRENT_NOTICE_VERSION);

            // The next open reads the stored version and does not show it again.
            first.unmount();
            upgradedWithAutoLogin(CURRENT_NOTICE_VERSION);
            await renderReady();
            expect(screen.queryByRole('dialog', { name: 'notice.title' })).toBeNull();
        });

        test('a brand-new profile (no stored version) is shown it before the welcome', async () => {
            jest.mocked(window.api.getSettings).mockResolvedValue(invalid({ app: {} }));
            await renderReady();
            expect(screen.getByRole('dialog', { name: 'notice.title' })).toBeTruthy();
            expect(mockProps.WelcomeModal.isOpen).toBe(false);

            fireEvent.click(screen.getByRole('button', { name: 'notice.acknowledge' }));
            await waitFor(() => expect(mockProps.WelcomeModal.isOpen).toBe(true));
        });

        test('unreadable settings count as not acknowledged', async () => {
            jest.mocked(window.api.getSettings).mockRejectedValue(new Error('unreadable'));
            await renderReady();
            expect(screen.getByRole('dialog', { name: 'notice.title' })).toBeTruthy();
        });

        test('a failed save with no error message is logged as it came', async () => {
            upgradedWithAutoLogin(0);
            await renderReady();
            jest.mocked(window.api.setSetting).mockRejectedValue(undefined);
            fireEvent.click(screen.getByRole('button', { name: 'notice.acknowledge' }));
            await waitFor(() =>
                expect(window.api.logError).toHaveBeenCalledWith(
                    'Failed to persist noticeAcknowledgedVersion: undefined',
                ),
            );
        });

        test('a failed save of the acknowledgement is logged and does not bring the notice back', async () => {
            upgradedWithAutoLogin(0);
            await renderReady();
            jest.mocked(window.api.setSetting).mockRejectedValue(new Error('disk full'));
            fireEvent.click(screen.getByRole('button', { name: 'notice.acknowledge' }));
            await waitFor(() =>
                expect(window.api.logError).toHaveBeenCalledWith(
                    'Failed to persist noticeAcknowledgedVersion: disk full',
                ),
            );
            await waitFor(() => expect(jest.mocked(window.api.getSettings).mock.calls.length).toBeGreaterThan(1));
            expect(screen.queryByRole('dialog', { name: 'notice.title' })).toBeNull();
        });
    });

    test('logout when idle just logs out', async () => {
        await renderReady();
        fireEvent.click(screen.getByTitle('app.logout'));
        await waitFor(() => expect(window.api.logout).toHaveBeenCalledTimes(1));
        expect(mockAutovote.stop).not.toHaveBeenCalled();
    });

    test('a logout the settings refused keeps the screen and says the user is still logged in', async () => {
        await renderReady();
        jest.mocked(window.api.logout).mockRejectedValueOnce(new Error('logout-not-saved'));

        fireEvent.click(screen.getByTitle('app.logout'));

        const alert = await screen.findByText('errors.logoutNotSavedTitle');
        expect(alert.closest('[role="alert"]')?.textContent).toContain('errors.logoutNotSavedDetail');
        fireEvent.click(
            within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'errors.dismiss' }),
        );
        expect(screen.queryByText('errors.logoutNotSavedTitle')).toBeNull();
    });

    test('a logout the settings refused, after auto-vote was stopped, says so; it points at the settings only for that cause', async () => {
        mockAutovote.running = true;
        mockAutovote.executionMode = 'voting';
        await renderReady();
        jest.mocked(window.api.logout).mockRejectedValueOnce(new Error('logout-not-saved'));

        fireEvent.click(screen.getByTitle('app.logout'));

        const alert = (await screen.findByText('errors.logoutNotSavedTitle')).closest('[role="alert"]') as HTMLElement;
        expect(alert.textContent).toContain('errors.logoutNotSavedDetail');
        expect(alert.textContent).toContain('errors.logoutNotSavedStopped');
    });

    test('a logout that failed for another reason does not blame the settings, and still says auto-vote was stopped', async () => {
        mockAutovote.running = true;
        mockAutovote.executionMode = 'voting';
        await renderReady();
        jest.mocked(window.api.logout).mockRejectedValueOnce(new Error('boom'));

        fireEvent.click(screen.getByTitle('app.logout'));

        const alert = (await screen.findByText('errors.logoutFailedTitle')).closest('[role="alert"]') as HTMLElement;
        expect(alert.textContent).toContain('errors.logoutFailedDetail');
        expect(alert.textContent).toContain('errors.logoutNotSavedStopped');
        expect(alert.textContent).not.toContain('errors.logoutNotSavedDetail');
    });

    test('a logout that failed before auto-vote could be stopped does not say it was', async () => {
        mockAutovote.running = true;
        mockAutovote.executionMode = 'voting';
        mockAutovote.stop.mockRejectedValueOnce(new Error('stop failed'));
        await renderReady();

        fireEvent.click(screen.getByTitle('app.logout'));

        const alert = (await screen.findByText('errors.logoutFailedTitle')).closest('[role="alert"]') as HTMLElement;
        expect(alert.textContent).not.toContain('errors.logoutNotSavedStopped');
        expect(window.api.logout).not.toHaveBeenCalled();
    });

    test('logout while autovote runs stops it first', async () => {
        mockAutovote.running = true;
        mockAutovote.executionMode = 'voting';
        await renderReady();
        fireEvent.click(screen.getByTitle('app.logout'));
        await waitFor(() => expect(window.api.logout).toHaveBeenCalledTimes(1));
        expect(mockAutovote.stop).toHaveBeenCalledTimes(1);
        expect(mockAutovote.stop.mock.invocationCallOrder[0]).toBeLessThan(
            jest.mocked(window.api.logout).mock.invocationCallOrder[0],
        );
    });

    test('logout while armed (a scenario active, voting paused) stops it first: only the mode says whether anything runs', async () => {
        mockAutovote.running = false;
        mockAutovote.executionMode = 'armed';
        await renderReady();
        fireEvent.click(screen.getByTitle('app.logout'));
        await waitFor(() => expect(window.api.logout).toHaveBeenCalledTimes(1));
        expect(mockAutovote.stop).toHaveBeenCalledTimes(1);
    });

    test('logout while stopped does not send a Stop', async () => {
        await renderReady();
        fireEvent.click(screen.getByTitle('app.logout'));
        await waitFor(() => expect(window.api.logout).toHaveBeenCalledTimes(1));
        expect(mockAutovote.stop).not.toHaveBeenCalled();
    });

    test('logout while a resume is held stops it first', async () => {
        mockAutovote.pendingStartAt = Date.now() + 30_000;
        await renderReady();
        fireEvent.click(screen.getByTitle('app.logout'));
        await waitFor(() => expect(window.api.logout).toHaveBeenCalledTimes(1));
        expect(mockAutovote.stop).toHaveBeenCalledTimes(1);
    });

    test.each([
        [new Error('net'), 'Error during logout: net'],
        ['plain', 'Error during logout: plain'],
        [null, 'Error during logout: null'],
    ])('a failed logout is logged (%p)', async (err, logged) => {
        jest.mocked(window.api.logout).mockRejectedValue(err);
        await renderReady();
        fireEvent.click(screen.getByTitle('app.logout'));
        await waitFor(() => expect(window.api.logError).toHaveBeenCalledWith(logged));
    });

    test('settings and logs modals open from the navbar and close via onClose', async () => {
        markPlatformKind('capacitor');
        await renderReady();
        expect(mockProps.SettingsModal.isOpen).toBe(false);
        fireEvent.click(screen.getByTitle('app.settings'));
        await waitFor(() => expect(mockProps.SettingsModal.isOpen).toBe(true));
        act(() => mockProps.SettingsModal.onClose());
        expect(mockProps.SettingsModal.isOpen).toBe(false);

        expect(mockProps.LogsModal.isOpen).toBe(false);
        fireEvent.click(screen.getByTitle('logs.title'));
        await waitFor(() => expect(mockProps.LogsModal.isOpen).toBe(true));
        act(() => mockProps.LogsModal.onClose());
        expect(mockProps.LogsModal.isOpen).toBe(false);
    });

    test('challenge settings open for the live challenge object, ignore a repeat, switch, and close', async () => {
        mockChallenges.challenges = invalid([
            { id: 5, title: 'Five' },
            { id: 6, title: 'Six' },
        ]);
        await renderReady();
        expect(mockProps.ChallengeSettingsModal).toMatchObject({ isOpen: false, challengeId: null, challenge: null });

        act(() => mockProps.ChallengesSection.onChallengeSettingsClick('5', 'Five'));
        expect(mockProps.ChallengeSettingsModal).toMatchObject({
            isOpen: true,
            challengeId: '5',
            challengeTitle: 'Five',
            challenge: mockChallenges.challenges[0],
        });

        // Same challenge while open: no state churn.
        const before = mockProps.ChallengeSettingsModal;
        act(() => mockProps.ChallengesSection.onChallengeSettingsClick('5', 'Five'));
        expect(mockProps.ChallengeSettingsModal).toBe(before);

        // A challenge no longer in the list resolves to null.
        act(() => mockProps.ChallengesSection.onChallengeSettingsClick('99', 'Gone'));
        expect(mockProps.ChallengeSettingsModal).toMatchObject({ challengeId: '99', challenge: null });

        act(() => mockProps.ChallengeSettingsModal.onClose());
        expect(mockProps.ChallengeSettingsModal).toMatchObject({ isOpen: false, challengeId: null });
    });

    test('the autovote controls get the mode and the Stop result, never the running flag, and delegate Start and Stop', async () => {
        mockAutovote.executionMode = 'armed';
        mockAutovote.lastStop = { outcome: 'requested', durable: false };
        mockAutovote.startPending = true;
        await renderReady();
        expect(mockProps.AutoVoteControls).toMatchObject({
            executionMode: 'armed',
            lastStop: { outcome: 'requested', durable: false },
            startPending: true,
            status: 'idle',
            statusClass: 'x',
        });
        expect(mockProps.AutoVoteControls).not.toHaveProperty('running');
        await act(async () => {
            await mockProps.AutoVoteControls.onStart();
        });
        expect(mockAutovote.start).toHaveBeenCalledTimes(1);
        await act(async () => {
            await mockProps.AutoVoteControls.onStop();
        });
        expect(mockAutovote.stop).toHaveBeenCalledTimes(1);

        act(() => mockProps.DiscoverSection.onJoined());
        expect(mockBankroll.refetch).toHaveBeenCalledTimes(1);
        expect(mockChallenges.refetch).toHaveBeenCalledTimes(1);
    });

    test.each([
        [new Error('bridge down'), 'Autovote start failed: bridge down'],
        [null, 'Autovote start failed: null'],
    ])('a Start that rejects (%p) is logged, not left unhandled', async (thrown, logged) => {
        await renderReady();
        mockAutovote.start.mockRejectedValueOnce(thrown);
        await act(async () => {
            await mockProps.AutoVoteControls.onStart();
        });
        expect(window.api.logError).toHaveBeenCalledWith(logged);
    });

    test("a held resume is passed down, and Start now / Don't resume start and stop it", async () => {
        mockAutovote.pendingStartAt = 1_700_000_000_000;
        await renderReady();
        expect(mockProps.AutoVoteControls.pendingStartAt).toBe(1_700_000_000_000);
        expect(mockProps.StatusHeader.pendingStartAt).toBe(1_700_000_000_000);
        await act(async () => {
            await mockProps.AutoVoteControls.onStartNow();
        });
        expect(mockAutovote.start).toHaveBeenCalledTimes(1);
        await act(async () => {
            await mockProps.AutoVoteControls.onCancelResume();
        });
        expect(mockAutovote.stop).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['start', 'Start now', 'Autovote start failed: down'],
        ['stop', "Don't resume", 'Autovote stop failed: down'],
    ] as const)('a rejected %s from %s is logged, not left unhandled', async (method, _label, logged) => {
        await renderReady();
        mockAutovote[method].mockRejectedValueOnce(new Error('down'));
        await act(async () => {
            await (method === 'start'
                ? mockProps.AutoVoteControls.onStartNow()
                : mockProps.AutoVoteControls.onCancelResume());
        });
        expect(window.api.logError).toHaveBeenCalledWith(logged);
    });

    test('each completed autovote cycle refreshes the header bankroll', async () => {
        const { rerender } = await renderReady();
        // cycles === 0 on mount: the hook's own mount fetch covers it.
        expect(mockBankroll.refetch).not.toHaveBeenCalled();

        mockAutovote.cycles = 1;
        rerender(<App />);
        await waitFor(() => expect(mockBankroll.refetch).toHaveBeenCalledTimes(1));

        mockAutovote.cycles = 2;
        rerender(<App />);
        await waitFor(() => expect(mockBankroll.refetch).toHaveBeenCalledTimes(2));
    });

    test('autovote running-changed events feed the challenges provider', async () => {
        const { unmount } = await renderReady();
        expect(mockProps.ChallengesProvider.autovoteRunning).toBe(false);
        act(() => {
            window.dispatchEvent(new CustomEvent('autovote:running-changed', { detail: true }));
        });
        expect(mockProps.ChallengesProvider.autovoteRunning).toBe(true);
        act(() => {
            window.dispatchEvent(new CustomEvent('autovote:running-changed', {}));
        });
        expect(mockProps.ChallengesProvider.autovoteRunning).toBe(false);

        // The listener is removed on unmount.
        unmount();
        const last = mockProps.ChallengesProvider;
        window.dispatchEvent(new CustomEvent('autovote:running-changed', { detail: true }));
        expect(mockProps.ChallengesProvider).toBe(last);
    });

    test('mountApp uses only the supplied container and can unmount', async () => {
        const siteRoot = document.createElement('div');
        siteRoot.id = 'root';
        siteRoot.textContent = 'site';
        const panel = document.createElement('div');
        document.body.append(siteRoot, panel);
        const root = mountApp(panel);
        await waitFor(() => expect(panel.textContent).toContain('app.title'));
        expect(siteRoot.textContent).toBe('site');
        act(() => root.unmount());
        expect(panel.textContent).toBe('');
    });

    test('importing App does not mount into the page', async () => {
        const root = document.createElement('div');
        root.id = 'root';
        document.body.appendChild(root);
        jest.isolateModules(() => {
            require('@/pages/App');
        });
        await Promise.resolve();
        expect(root.textContent).toBe('');
    });

    describe('the effective presentation', () => {
        let bus: ReturnType<typeof installEffectiveBus>;
        const savedTheme = (theme: string) =>
            jest.mocked(window.api.getSettings).mockResolvedValue(
                invalid({
                    app: { theme, onboardingCompleted: true, noticeAcknowledgedVersion: CURRENT_NOTICE_VERSION },
                }),
            );
        const projection = (revision: number, values: Record<string, ReturnType<typeof text>>) => ({
            success: true,
            ...settingsOf(revision, values),
        });

        beforeEach(() => {
            bus = installEffectiveBus();
            window.api.setGlobalDefault = jest.fn().mockResolvedValue(true);
        });

        test("paints a running scenario's theme over the saved one, and the saved one again on withdrawal, writing nothing", async () => {
            savedTheme('light');
            bus.answer({ settings: projection(5, { theme: text('dark', 'scenario') }) });
            await renderReady();
            await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));

            act(() => bus.fireSettings(settingsOf(6, { theme: text('light') })));
            expect(document.documentElement.getAttribute('data-theme')).toBe('light');
            expect(window.api.setSetting).not.toHaveBeenCalled();
            expect(window.api.setGlobalDefault).not.toHaveBeenCalled();
        });

        test('ignores a stale event', async () => {
            savedTheme('light');
            bus.answer({ settings: projection(5, { theme: text('dark', 'scenario') }) });
            await renderReady();
            await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
            act(() => bus.fireSettings(settingsOf(5, { theme: text('light') })));
            act(() => bus.fireSettings(settingsOf(2, { theme: text('light') })));
            expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
        });

        test('restores the theme on focus after a missed withdrawal (no event arrived)', async () => {
            savedTheme('light');
            bus.answer({ settings: projection(5, { theme: text('dark', 'scenario') }) });
            await renderReady();
            await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
            bus.answer({ settings: projection(6, { theme: text('light') }) });
            await act(async () => {
                window.dispatchEvent(new Event('focus'));
            });
            await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('light'));
        });

        test('paints the saved theme until the host has published one', async () => {
            savedTheme('cupcake');
            await renderReady();
            expect(document.documentElement.getAttribute('data-theme')).toBe('cupcake');
        });

        test('keeps the last painted theme and shows an inline warning with the reason when one cannot be read', async () => {
            savedTheme('light');
            bus.answer({ settings: projection(5, { theme: text('dark', 'scenario') }) });
            await renderReady();
            await waitFor(() => expect(document.documentElement.getAttribute('data-theme')).toBe('dark'));
            expect(screen.queryByText('app.effectiveUnavailableTitle')).toBeNull();

            act(() => bus.fireSettings(settingsOf(6, { theme: gone('publication-expired') })));

            expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
            const warning = screen.getByText('app.effectiveUnavailableTitle').closest('.alert') as HTMLElement;
            expect(warning.className).toContain('alert-warning');
            expect(warning.textContent).toContain('app.effectiveUnavailableReason');

            act(() => bus.fireSettings(settingsOf(7, { theme: text('light') })));
            expect(screen.queryByText('app.effectiveUnavailableTitle')).toBeNull();
        });

        test('hands the cards the effective density with its revision', async () => {
            bus.answer({
                settings: projection(5, { compactCards: flag(true, 'scenario'), compactCardActions: flag(false) }),
            });
            await renderReady();
            await waitFor(() =>
                expect(mockProps.ChallengesSection.effectiveDensity).toEqual({
                    compactCards: true,
                    compactCardActions: false,
                    revision: 5,
                }),
            );
        });

        test('hands the cards nothing before the host has published a projection', async () => {
            await renderReady();
            expect(mockProps.ChallengesSection.effectiveDensity).toBeNull();
        });
    });
});
