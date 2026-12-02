import type { Challenge } from '../../core/types/gurushots';
import type { RendererGlobals } from '../../core/types/capacitor';
import type { BackgroundHost } from '../../core/autovote/controller';
import type { RemoteTransport } from '../../core/remote/relays';
import { createRoot } from 'react-dom/client';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { TranslationProvider, useTranslation } from '@/contexts/TranslationContext';
import { ChallengesProvider, useChallenges } from '@/contexts/ChallengesContext';
import type { ChallengesContextValue } from '@/contexts/ChallengesContext';
import { AutovoteProvider, useAutovote } from '@/contexts/AutovoteContext';
import { noopBackgroundHost } from '@/contexts/noopBackgroundHost';
import { UpdateProvider } from '@/contexts/UpdateContext';
import { useSettings } from '@/api/useSettings';
import { useEffectiveSettings } from '@/api/useEffectiveSettings';
import { EffectiveUnavailableNotice } from '@/components/ui/EffectiveUnavailableNotice';
import { LOGOUT_NOT_SAVED } from '../../core/ipc/logoutCode';
import { useBankroll } from '@/api/useBankroll';
import { useAutoJoinActive } from '@/api/useAutoJoinActive';
import { useAutoClaimStatus } from '@/api/useAutoClaimStatus';
import { Navbar } from '@/components/layout/Navbar';
import { AutoVoteControls } from '@/components/app/AutoVoteControls';
import { StatusHeader } from '@/components/app/StatusHeader';
import { DiscoverSection } from '@/components/app/DiscoverSection';
import { ChallengesSection } from '@/components/app/ChallengesSection';
import { SettingsModal } from '@/components/app/SettingsModal';
import { ChallengeSettingsModal } from '@/components/app/ChallengeSettingsModal';
import { LogsModal } from '@/components/app/LogsModal';
import { UpdateDialog } from '@/components/app/UpdateDialog';
import { WelcomeModal } from '@/components/app/WelcomeModal';
import { UnofficialNoticeModal } from '@/components/app/UnofficialNoticeModal';
import { SettingsRecoveryNotice } from '@/components/app/SettingsRecoveryNotice';
import { ImportReportModal } from '@/components/app/ImportReportModal';
import { PageLoader } from '@/components/ui/LoadingSpinner';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { ScrollToTopButton } from '@/components/ui/ScrollToTopButton';
import { useDisclosure } from '@/hooks/useDisclosure';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { useNoticeGate } from '@/hooks/useNoticeGate';
import { effectiveTimezone } from '../../core/settings/uiDefaults';
import * as ipc from '@/api/ipc';
import { errorMessage } from '../../core/errorMessage';

const NO_CHALLENGE: { id: Challenge['id'] | null; title: string } = { id: null, title: '' };

/**
 * Show the first-run welcome once per launch until dismissed. A ref (not
 * settings state) gates it: a failed persist triggers a settings refetch that
 * re-runs the effect with the flag still false, and without the ref that would
 * reopen the modal mid-session. Persisted via the settings facade so it stays
 * dismissed across launches/platforms.
 */
function useWelcomeGate(
    settings: ReturnType<typeof useSettings>['settings'],
    settingsLoading: boolean,
    updateSetting: ReturnType<typeof useSettings>['updateSetting'],
) {
    const [welcomeOpen, setWelcomeOpen] = useState(false);
    const welcomeHandledRef = useRef(false);
    const settingsReady = !settingsLoading && Boolean(settings);
    const onboardingCompleted = settings?.app.onboardingCompleted;
    useEffect(() => {
        if (welcomeHandledRef.current) return;
        if (settingsReady && !onboardingCompleted) {
            welcomeHandledRef.current = true;
            setWelcomeOpen(true);
        }
    }, [settingsReady, onboardingCompleted]);

    const handleWelcomeClose = useCallback(async () => {
        setWelcomeOpen(false);
        try {
            await updateSetting('onboardingCompleted', true);
        } catch (err) {
            // Won't reappear this session (ref-gated); log so a persistent
            // write failure (e.g. Android storage I/O) stays diagnosable.
            await ipc.logRendererError(`Failed to persist onboardingCompleted: ${errorMessage(err) || err}`);
        }
    }, [updateSetting]);

    return { welcomeOpen, handleWelcomeClose };
}

/**
 * Which challenge the per-challenge settings modal is open for.
 */
function useChallengeSettingsTarget(challenges: ReturnType<typeof useChallenges>['challenges']) {
    const [isOpen, setIsOpen] = useState(false);
    const [selected, setSelected] = useState(NO_CHALLENGE);

    // Live challenge object backing the modal. Resolved from the context (not
    // snapshotted) so its applicability hints re-render as the challenge
    // auto-refreshes — a freed entry slot re-enables Auto Fill without
    // reopening.
    const selectedChallenge = useMemo(
        () => challenges.find((c) => String(c.id) === String(selected.id)) ?? null,
        [challenges, selected.id],
    );

    // Skip when the modal is already open for the same challenge so rapid taps
    // don't churn parent state and re-thrash the modal's effects (rapid clicks
    // could produce a blank page when the in-flight load raced the
    // re-render). No refetch on open: challenge state is tick-driven (60s
    // auto-refresh) and selectedChallenge is derived live from that context,
    // so the modal's applicability hints stay current without an imperative
    // fetch.
    const open = useCallback(
        (challengeId: Challenge['id'], challengeTitle: string) => {
            if (isOpen && selected.id === challengeId) return;
            setSelected({ id: challengeId, title: challengeTitle });
            setIsOpen(true);
        },
        [isOpen, selected.id],
    );

    const close = useCallback(() => {
        setIsOpen(false);
        setSelected(NO_CHALLENGE);
    }, []);

    return { isOpen, selected, selectedChallenge, open, close };
}

/**
 * The app's modals and dialogs, each isolated in its own ErrorBoundary.
 */
function AppModals({
    settingsModal,
    challengeSettings,
    logsModal,
    welcomeOpen,
    onWelcomeClose,
    noticeOpen,
    onNoticeAcknowledge,
}: {
    settingsModal: ReturnType<typeof useDisclosure>;
    challengeSettings: ReturnType<typeof useChallengeSettingsTarget>;
    logsModal: ReturnType<typeof useDisclosure>;
    welcomeOpen: boolean;
    onWelcomeClose: () => Promise<void>;
    noticeOpen: boolean;
    onNoticeAcknowledge: () => Promise<void>;
}) {
    return (
        <>
            {/* Settings Modal */}
            <ErrorBoundary>
                <SettingsModal isOpen={settingsModal.isOpen} onClose={settingsModal.close} />
            </ErrorBoundary>

            {/* Challenge Settings Modal — keyed by challenge id so a
                challenge change forces a fresh modal instance with no
                carry-over state from a previous open. */}
            <ErrorBoundary>
                <ChallengeSettingsModal
                    key={challengeSettings.selected.id ?? 'closed'}
                    isOpen={challengeSettings.isOpen}
                    onClose={challengeSettings.close}
                    challengeId={challengeSettings.selected.id}
                    challengeTitle={challengeSettings.selected.title}
                    challenge={challengeSettings.selectedChallenge}
                />
            </ErrorBoundary>

            {/* In-app Logs viewer (Android; Electron uses the menu window) */}
            <ErrorBoundary>
                <LogsModal isOpen={logsModal.isOpen} onClose={logsModal.close} />
            </ErrorBoundary>

            {/* Update Dialog */}
            <UpdateDialog />

            {/* The unofficial-app notice, shown at the next open after an install or a change to its text */}
            <ErrorBoundary>
                <UnofficialNoticeModal isOpen={noticeOpen} onAcknowledge={() => void onNoticeAcknowledge()} />
            </ErrorBoundary>

            {/* What the import of settings.json left unresolved, once */}
            <ErrorBoundary>
                <ImportReportModal hold={noticeOpen || welcomeOpen} />
            </ErrorBoundary>

            {/* First-run onboarding — after the notice, never on top of it */}
            <ErrorBoundary>
                <WelcomeModal isOpen={welcomeOpen && !noticeOpen} onClose={onWelcomeClose} />
            </ErrorBoundary>
        </>
    );
}

/**
 * The notice for a logout that did not end (the sign-in is still stored): what failed, and whether auto-vote was
 * stopped on the way. `refused`: the settings did not take the sign-out; otherwise something else failed.
 */
function LogoutProblemAlert({
    problem,
    onDismiss,
}: {
    problem: { refused: boolean; stopped: boolean };
    onDismiss: () => void;
}) {
    const { t } = useTranslation();
    return (
        <div role="alert" className="alert alert-error mb-4 text-sm items-start">
            <div className="flex-1 space-y-1">
                <p className="font-semibold">
                    {t(problem.refused ? 'errors.logoutNotSavedTitle' : 'errors.logoutFailedTitle')}
                </p>
                <p>
                    {t(problem.refused ? 'errors.logoutNotSavedDetail' : 'errors.logoutFailedDetail')}
                    {problem.stopped && ` ${t('errors.logoutNotSavedStopped')}`}
                </p>
            </div>
            <button type="button" className="btn btn-sm max-sm:min-h-10" onClick={onDismiss}>
                {t('errors.dismiss')}
            </button>
        </div>
    );
}

/** A missing list has no counts. Keep last-known cards during refresh failures. */
const challengeSummary = ({ challenges, loading, error }: ChallengesContextValue, isLoggedIn: boolean) =>
    challenges.length > 0 || (isLoggedIn && !loading && !error) ? challenges : null;

/** Main app content (inside all providers). */
function AppContent() {
    // Where focus goes when the settings notice has nothing of its own left to return it to.
    const mainRef = useRef<HTMLElement>(null);
    // A logout that did not end (the sign-in is still stored): the screen stays, and says why. `refused`: the settings did
    // not take the sign-out; otherwise something else failed. `stopped`: auto-vote was stopped on the way.
    const [logoutProblem, setLogoutProblem] = useState<{ refused: boolean; stopped: boolean } | null>(null);
    const { ready, t } = useTranslation();
    const { settings, loading: settingsLoading, updateSetting } = useSettings();
    const challengeState = useChallenges();
    const { challenges, refetch: refetchChallenges } = challengeState;
    const { bankroll, refetch: refetchBankroll } = useBankroll();
    const { active: autoJoinActive } = useAutoJoinActive();
    const autovote = useAutovote();
    const autoClaimStatus = useAutoClaimStatus(autovote.nextRunAt, autovote.running);
    const settingsModal = useDisclosure();
    // In-app log viewer; the Navbar button is Capacitor-gated.
    const logsModal = useDisclosure();
    const challengeSettings = useChallengeSettingsTarget(challenges);
    const notice = useNoticeGate(settings, settingsLoading, updateSetting);
    const { welcomeOpen, handleWelcomeClose } = useWelcomeGate(settings, settingsLoading, updateSetting);

    // What the installation paints now: the saved theme, or a running scenario's over it. The saved value is only the
    // fallback before the host has published one; a form's preview is the form's own and is painted over by the next projection.
    const { settings: effective, applied: effectiveApplied } = useEffectiveSettings();
    useDocumentTheme(effective?.theme ?? settings?.app.theme, effectiveApplied);
    const effectiveDensity = useMemo(
        () =>
            effective === null
                ? null
                : {
                      compactCards: effective.compactCards,
                      compactCardActions: effective.compactCardActions,
                      revision: effective.revision,
                  },
        [effective],
    );

    // After a join changes state, refresh balances + the active-challenge list.
    const handleJoined = useCallback(() => {
        void refetchBankroll();
        void refetchChallenges();
    }, [refetchBankroll, refetchChallenges]);

    // An autovote cycle can spend or earn currency (auto-join, turbos, key
    // unlocks, fills, reward claims), but only the challenge list is refreshed
    // by the provider — re-read the balances after every completed cycle too,
    // or the header bankroll stays frozen at its mount-time value.
    useEffect(() => {
        if (autovote.cycles > 0) void refetchBankroll();
    }, [autovote.cycles, refetchBankroll]);

    const handleLogout = useCallback(async () => {
        setLogoutProblem(null);
        let stopped = false;
        try {
            // Stop autovote if running, or held at launch for a resume
            // Armed (a scenario active, voting paused) is running too: only the mode says whether anything is.
            if (autovote.executionMode !== 'stopped' || autovote.pendingStartAt !== null) {
                await autovote.stop();
                stopped = true;
            }
            await ipc.logout();
        } catch (err) {
            await ipc.logRendererError(`Error during logout: ${errorMessage(err) || err}`);
            // The user is still logged in, and is told why: the settings refused the sign-out, or something else failed.
            setLogoutProblem({ refused: errorMessage(err) === LOGOUT_NOT_SAVED, stopped });
        }
    }, [autovote]);

    // start/stop await bridge calls; a failure there must reach the log
    // rather than surface as an unhandled rejection from a click.
    const logAutovoteFailure = useCallback(async (action: string, run: () => Promise<void>) => {
        try {
            await run();
        } catch (err) {
            await ipc.logRendererError(`Autovote ${action} failed: ${errorMessage(err) || err}`);
        }
    }, []);
    // Start now (a held resume) and Run / Resume voting are the same request: the controller tells them apart by its mode.
    const handleStart = useCallback(
        () => logAutovoteFailure('start', autovote.start),
        [autovote.start, logAutovoteFailure],
    );
    const handleStop = useCallback(
        () => logAutovoteFailure('stop', autovote.stop),
        [autovote.stop, logAutovoteFailure],
    );

    // Show loading while initializing
    if (!ready || settingsLoading) {
        return <PageLoader text={t('common.loading')} />;
    }

    const timezone = effectiveTimezone(settings?.app.timezone);
    const isMock = settings?.app.mock || false;
    const isLoggedIn = !!settings?.hasToken;

    return (
        <div className="min-h-screen bg-base-200">
            {/* The banner: the notices and the navbar. The main landmark below holds the page's content. */}
            <header className="container mx-auto px-4 pt-4 max-w-4xl">
                <ErrorBoundary>
                    <SettingsRecoveryNotice returnFocusTo={mainRef} />
                    {logoutProblem && (
                        <LogoutProblemAlert problem={logoutProblem} onDismiss={() => setLogoutProblem(null)} />
                    )}
                    <EffectiveUnavailableNotice reasons={Object.values(effective?.unavailable ?? {})} />

                    <Navbar
                        isMock={isMock}
                        onLogsClick={logsModal.open}
                        onSettingsClick={settingsModal.open}
                        onLogout={handleLogout}
                    />
                </ErrorBoundary>
            </header>
            <main
                ref={mainRef}
                aria-label={t('app.mainContent')}
                tabIndex={-1}
                className="container mx-auto px-4 pb-4 max-w-4xl focus-visible:ring-base-content focus-visible:ring-2 focus-visible:outline-none"
            >
                <ErrorBoundary>
                    {/* Autovote Controls */}
                    <AutoVoteControls
                        executionMode={autovote.executionMode}
                        lastStop={autovote.lastStop}
                        startPending={autovote.startPending}
                        status={autovote.status}
                        statusClass={autovote.statusClass}
                        error={autovote.error}
                        lastRun={autovote.lastRun}
                        cycles={autovote.cycles}
                        onStart={handleStart}
                        onStop={handleStop}
                        autoJoinActive={autoJoinActive}
                        pendingStartAt={autovote.pendingStartAt}
                        onStartNow={handleStart}
                        onCancelResume={handleStop}
                    />

                    {/* At-a-glance status summary — counts + next-action countdown + bankroll */}
                    <StatusHeader
                        challenges={challengeSummary(challengeState, isLoggedIn)}
                        nextRunAt={autovote.nextRunAt}
                        running={autovote.running}
                        bankroll={bankroll}
                        autoClaimStatus={autoClaimStatus}
                        pendingStartAt={autovote.pendingStartAt}
                    />

                    {/* Challenges Section — the primary view (joined/active) */}
                    <ChallengesSection
                        timezone={timezone}
                        autovoteRunning={autovote.running}
                        autovoteCycles={autovote.cycles}
                        isLoggedIn={isLoggedIn}
                        onChallengeSettingsClick={challengeSettings.open}
                        bankroll={bankroll}
                        onBankrollChanged={refetchBankroll}
                        effectiveDensity={effectiveDensity}
                    />

                    {/* Discover — un-joined challenges, collapsed below the main list */}
                    <ErrorBoundary>
                        <DiscoverSection
                            isLoggedIn={isLoggedIn}
                            bankroll={bankroll}
                            onJoined={handleJoined}
                            timezone={timezone}
                        />
                    </ErrorBoundary>

                    <AppModals
                        settingsModal={settingsModal}
                        challengeSettings={challengeSettings}
                        logsModal={logsModal}
                        welcomeOpen={welcomeOpen && !notice.pending}
                        onWelcomeClose={handleWelcomeClose}
                        noticeOpen={notice.open}
                        onNoticeAcknowledge={notice.acknowledge}
                    />
                </ErrorBoundary>
            </main>

            {/* Back-to-top for the long challenges list */}
            <ScrollToTopButton />
        </div>
    );
}

/**
 * App with Autovote provider (needs challenges refetch callback)
 */
function AppWithAutovote({
    backgroundHost,
    remoteTransport,
}: {
    backgroundHost: BackgroundHost;
    remoteTransport?: RemoteTransport;
}) {
    const { refetch } = useChallenges();

    return (
        <AutovoteProvider
            onChallengesRefresh={refetch}
            backgroundHost={backgroundHost}
            remoteTransport={remoteTransport}
        >
            <AppContent />
        </AutovoteProvider>
    );
}

/**
 * App with Challenges provider
 */
function AppWithChallenges({
    backgroundHost,
    remoteTransport,
}: {
    backgroundHost: BackgroundHost;
    remoteTransport?: RemoteTransport;
}) {
    const [autovoteRunning, setAutovoteRunning] = useState(false);

    // AutovoteProvider dispatches 'autovote:running-changed' whenever its
    // state.running toggles, so we don't need to poll. The only event that
    // can fire before this listener attaches is AutovoteProvider's initial
    // running=false sync (child effects run before parent effects in the
    // same commit), which matches the initial state here; the auto-resume
    // path awaits IPC first, so its running=true event always lands after
    // the listener is attached.
    useEffect(() => {
        const handler = (e: Event) => setAutovoteRunning(!!(e as CustomEvent<unknown>).detail);
        window.addEventListener('autovote:running-changed', handler);
        return () => window.removeEventListener('autovote:running-changed', handler);
    }, []);

    return (
        <ChallengesProvider autovoteRunning={autovoteRunning}>
            <AppWithAutovote backgroundHost={backgroundHost} remoteTransport={remoteTransport} />
        </ChallengesProvider>
    );
}

/**
 * Main App component with all providers
 */
function App({
    backgroundHost = noopBackgroundHost,
    remoteTransport,
}: {
    backgroundHost?: BackgroundHost;
    remoteTransport?: RemoteTransport;
}) {
    return (
        <TranslationProvider>
            <UpdateProvider>
                <AppWithChallenges backgroundHost={backgroundHost} remoteTransport={remoteTransport} />
            </UpdateProvider>
        </TranslationProvider>
    );
}

// Mount the React app at module load. The Capacitor entry sets
// __capacitorBootstrap before importing this module so it can defer
// mounting until after the bridge is installed and settings are
// hydrated; everywhere else (Electron) auto-mounts. The background host
// is the shell's choice: the no-op host here, the Capacitor bridges from
// shells/capacitor/page.tsx (via mountForToken). Returns the root it created
// (null without a container) so the single-document shells can unmount
// the previous tree — and dispose its autovote controller — on a swap.
export const mountApp = (
    backgroundHost: BackgroundHost = noopBackgroundHost,
    remoteTransport?: RemoteTransport,
): ReturnType<typeof createRoot> | null => {
    const container = document.getElementById('root');
    if (!container) {
        return null;
    }
    const root = createRoot(container);
    root.render(<App backgroundHost={backgroundHost} remoteTransport={remoteTransport} />);
    return root;
};

// Deferred via queueMicrotask: ESM hoists shells/capacitor/page.tsx's static
// imports above its `globalThis.__capacitorBootstrap = true;` assignment,
// so a synchronous check at module load would see the flag undefined
// and double-mount on top of Login.tsx, breaking React's reconciler.
queueMicrotask(() => {
    if (!(globalThis as RendererGlobals).__capacitorBootstrap) {
        mountApp(noopBackgroundHost);
    }
});

export default App;
