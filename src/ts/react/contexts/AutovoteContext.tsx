import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createAutovoteController } from '../../core/autovote/controller';
import { createRemoteAutovoteController } from '../../core/autovote/remote';
import { noopBackgroundHost } from './noopBackgroundHost';
import { useRendererEnvironment } from './RendererEnvironment';
import { createDeadlineNotifier, deliverElectronNotification } from '../notifications/deadlineNotifier';
import { createRendererScenarioNotifier } from '../notifications/scenarioNotifier';
import { useLatestRef } from '../hooks/useLatestRef';
import { rendererTranslator } from '../../core/translations/renderer';
import { platformKind } from '../../core/platform/kind';
import { pushAutovoteStateToActiveHost, useDesktopRemoteHost } from '../api/remoteHost';
import * as ipc from '../api/ipc';
import { isNativePlatform } from '../api/usePlatformCapabilities';
import { dateLocale } from '../utils/formatters';

import type { ComponentChildren } from 'preact';
import type { RemoteTransport } from '../../core/remote/relays';
import type { AutovoteController, AutovoteHost, BackgroundHost, CycleNotifier } from '../../core/autovote/controller';
import type { AutovoteState } from '../../core/autovote/state';

/**
 * What useAutovote returns: the state machine's state plus its controls.
 */
export type AutovoteContextValue = AutovoteState & {
    /** The user's Run (stopped) or Resume voting (armed). */
    start: () => Promise<void>;
    /** Full Stop. */
    stop: () => Promise<void>;
    rearmSchedule: () => Promise<void>;
    /**
     * A Run / Resume is on its way: sent to a computer that has not answered yet (the paired phone), or still awaiting the
     * fence's admission in this window (the mode does not show voting yet). Stop all automation is offered while it is.
     */
    startPending: boolean;
};

const AutovoteContext = createContext<AutovoteContextValue | null>(null);

/**
 * Build the per-cycle OS notifier for this platform — deadline warnings plus
 * scenario notices — on Electron; `null` on native Android, where the native
 * foreground service is authoritative — so the notifier is NOT wired there at
 * all (that both avoids a dual-loop double-fire and the per-cycle IPC that
 * would only be discarded). See deadlineNotifier.ts header.
 */
function createRendererDeadlineNotifier(): CycleNotifier | null {
    // Native Android gets `null` — the native foreground service is authoritative there.
    const deliver = isNativePlatform() ? null : deliverElectronNotification;
    if (!deliver) return null;
    const shared = {
        // The installation's effective value (the saved one, or the published phase over it), not the saved default.
        getSetting: (key: string) => ipc.getEffectiveSetting(key, null),
        // The core uses closures, no `this`, so the method passes unbound.
        translate: rendererTranslator.t,
        deliver,
        log: (msg: string) => ipc.logRendererDebug(msg),
    };
    const deadlines = createDeadlineNotifier({
        ...shared,
        getDeadlineActions: (challenge) => ipc.getDeadlineActions(challenge),
    });
    const scenarios = createRendererScenarioNotifier({
        ...shared,
        getScenarioStatus: (challengeId) => ipc.getScenarioStatus(challengeId),
    });
    // Both are self-contained and never throw.
    return (challenges, now) => Promise.all([deadlines(challenges, now), scenarios(challenges)]);
}

/**
 * The controller's routes to the host (the priority Stop fence, the installation's publication, the account's wake sources and
 * the installation-only cycle), over IPC. The Android app's window uses them too: its Stop reaches the native service first
 * (shells/capacitor/bridge/capacitor.ts), and its fence is a native side store that the service and the alarms read.
 */
const hostRoutes = (): Partial<AutovoteHost> => ({
    stopFence: ipc.createStopFencePort(),
    runArmedCycle: ipc.runArmedCycle,
    getAccountWake: ipc.getAccountWakeFromHost,
    withdrawInstallation: ipc.withdrawInstallationOnHost,
    reArmInstallation: ipc.rearmInstallationOnHost,
});

/**
 * Provider for the autovote state machine. A thin adapter over the autovote
 * controller (src/ts/core/autovote/controller.ts, which owns the renderer's
 * cadence chain): it builds the controller's host once per mount — the bridge
 * IPC, the page translator and locale formatting, the platform-picked
 * deadline notifier, and the injected background host — subscribes React to
 * the controller's state, and renders. On the `remote` kind it builds the
 * relayed remote controller instead (never the local one), and on the
 * `electron` kind it mounts the remote-access host while the feature is on.
 */
export function AutovoteProvider({
    children,
    onChallengesRefresh,
    // Read once per mount, when the host is built: a prop identity change
    // later in the mount's life does not reach the controller.
    backgroundHost = noopBackgroundHost,
    // The phone's pairing transport, passed by the remote page; the remote
    // kind fails closed without it.
    remoteTransport,
}: {
    children?: ComponentChildren;
    onChallengesRefresh?: () => unknown;
    backgroundHost?: BackgroundHost;
    remoteTransport?: RemoteTransport;
}) {
    // The controller reads the latest refresh identity on each use, so a new
    // identity never re-arms the chain.
    const refreshRef = useLatestRef(onChallengesRefresh);
    const remote = platformKind() === 'remote';
    const environment = useRendererEnvironment();
    const isAccountReady = environment?.isAccountReady;

    // Built once per mount. The deadline notifier is created once (a fresh
    // instance each render would never dedupe): it holds the fired-key Set +
    // re-entrancy guard across cycles.
    const hostRef = useRef<AutovoteHost | null>(null);
    if (!remote && hostRef.current === null) {
        hostRef.current = {
            runVotingCycle: ipc.runVotingCycle,
            getSettings: ipc.getSettings,
            isAccountReady: isAccountReady ? async () => isAccountReady() : undefined,
            getSetting: ipc.getSetting,
            getEffectiveSetting: ipc.getEffectiveSetting,
            getCadenceInputs: ipc.getCadenceInputs,
            getGlobalDefault: ipc.getGlobalDefault,
            getActiveChallenges: ipc.getActiveChallenges,
            setCancelVoting: ipc.setCancelVoting,
            setSetting: ipc.setSetting,
            getEnvironmentInfo: ipc.getEnvironmentInfo,
            callOrNull: ipc.callOrNull,
            logRendererDebug: ipc.logRendererDebug,
            logRendererWarning: ipc.logRendererWarning,
            onCadenceDelay: environment?.onCadenceDelay,
            logRendererError: ipc.logRendererError,
            setTimeout: (callback, ms) => setTimeout(callback, ms),
            clearTimeout: (handle) => clearTimeout(handle),
            background: backgroundHost,
            formatTime: (ms) => new Date(ms).toLocaleTimeString(dateLocale()),
            translate: rendererTranslator.t,
            notifier: createRendererDeadlineNotifier(),
            getOnChallengesRefresh: () => refreshRef.current,
            ...hostRoutes(),
        };
    }

    // One controller per mount, created at render time; the effect below
    // resumes it on mount and disposes it in the cleanup. The remote kind
    // builds the relayed controller — never the local one, so a phone can
    // never run a second voting timer. Fails closed: the remote page always
    // passes the transport its bridge runs on.
    if (remote && remoteTransport === undefined) {
        throw new Error('The remote renderer must be mounted with its pairing transport');
    }
    const controllerRef = useRef<AutovoteController | null>(null);
    if (controllerRef.current === null) {
        controllerRef.current = remote
            ? createRemoteAutovoteController({
                  transport: remoteTransport as RemoteTransport,
                  getOnChallengesRefresh: () => refreshRef.current,
              })
            : createAutovoteController(hostRef.current as AutovoteHost);
    }
    const controller = controllerRef.current;

    // React sees the controller's state through a subscription. The
    // subscription effect is declared before the resume effect, so it is
    // attached before the mount-time auto-resume can change any state.
    const [state, setState] = useState<AutovoteState>(controller.getState);
    useEffect(() => controller.subscribe(() => setState(controller.getState())), [controller]);

    // Publishing through a window CustomEvent lets the ancestor tree
    // (AppWithChallenges, which feeds ChallengesProvider's autovoteRunning
    // prop) react without a 1-Hz polling timer or a window.* global.
    // dispatchEvent + CustomEvent exist in every target (Electron Chromium,
    // Capacitor WebView, happy-dom test env). The effect also fires the
    // initial running=false dispatch on mount — AppWithChallenges' listener
    // attaches after it (child effects run before parent effects in the same
    // commit) and matches on the initial state.
    useEffect(() => {
        window.dispatchEvent(new CustomEvent('autovote:running-changed', { detail: state.running }));
    }, [state.running]);

    // The desktop's remote host relays every state change to the paired phones.
    useEffect(() => {
        pushAutovoteStateToActiveHost(state);
    }, [state]);

    useDesktopRemoteHost(controller);

    // The mount-time auto-resume, once per mount; dispose() cancels the
    // timers and any pending resume, and never touches persisted state.
    useEffect(() => {
        void controller.maybeResume();
        return () => controller.dispose();
    }, [controller]);

    // Stable per mount: the controller reads the latest onChallengesRefresh
    // identity at call time (through the host), so the controls never need to
    // track it. The local Run is wrapped for the window before the state shows it: admission can await the
    // fence, and Stop all automation is offered through that window too (a Stop during admission is exactly
    // what the gate's checks handle).
    const [localStartPending, setLocalStartPending] = useState(false);
    const start = useCallback(async () => {
        setLocalStartPending(true);
        try {
            await controller.start();
        } finally {
            setLocalStartPending(false);
        }
    }, [controller]);
    const stop = useCallback(() => controller.stop(), [controller]);
    const rearmSchedule = useCallback(() => controller.rearmSchedule(), [controller]);

    // Memoized so consumers re-render only when the state or a control
    // actually changes, not on every provider render (e.g. when the parent
    // re-renders with the same onChallengesRefresh).
    const value = useMemo(
        () => ({
            ...state,
            start,
            stop,
            rearmSchedule,
            // The state is replaced on every change the controller makes, so this is read afresh with it.
            startPending: localStartPending || (controller.getStartPending?.() ?? false),
        }),
        [state, start, stop, rearmSchedule, controller, localStartPending],
    );

    return <AutovoteContext.Provider value={value}>{children}</AutovoteContext.Provider>;
}

/**
 * Hook to access autovote state and controls
 */
export function useAutovote(): AutovoteContextValue {
    const context = useContext(AutovoteContext);
    if (!context) {
        throw new Error('useAutovote must be used within an AutovoteProvider');
    }
    return context;
}
