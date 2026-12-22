import { canStart, isCommand, isDevMessage } from './messages';
import { bookmarkletStandalone as en } from '../../core/translations/english';
import { bookmarkletStandalone as lv } from '../../core/translations/latvian';
import { readPendingState } from './run/pending';
import type { PanelCommand, StandaloneStatus } from './messages';
import type { SiteAngular } from './pageAdapter';
import type { ActiveLimits } from './run/runtime';

export interface StandaloneControls {
    status(): StandaloneStatus;
    limits(): string;
    command(command: 'start' | 'stop' | 'reconcile'): void;
    requestClose(): boolean;
    subscribe(update: (status: StandaloneStatus) => void): () => void;
    settings?: {
        read(): { exposure: number; exposureTarget: number };
        save(key: 'exposure' | 'exposureTarget', value: number): boolean;
    };
}

declare const __BOOKMARKLET_DEV_ORIGIN__: string;
declare const __BOOKMARKLET_DEV_CAPABILITY__: string;
const DEV_ORIGIN = typeof __BOOKMARKLET_DEV_ORIGIN__ === 'string' ? __BOOKMARKLET_DEV_ORIGIN__ : '';
const DEV_CAPABILITY = typeof __BOOKMARKLET_DEV_CAPABILITY__ === 'string' ? __BOOKMARKLET_DEV_CAPABILITY__ : '';

const PAGES_ORIGIN = 'https://isthisgitlab.github.io';
const PAGES_PATH = '/gurushots-auto-vote/bookmarklet/';
const HOST_ORIGIN = 'https://gurushots.com';
const FRAME_ID = 'gurushots-auto-vote-bookmarklet';
const INSTANCE = Symbol.for('gurushots-auto-vote.bookmarklet');

function approveStart(win: Window, controls: StandaloneControls, open: () => boolean): void {
    if (!canStart(controls.status())) return;
    const limits = controls.limits().trim();
    if (!limits) return;
    const text = win.navigator.language.toLowerCase().startsWith('lv') ? lv : en;
    if (
        win.confirm(`${text.confirmStart}\n\n${limits}\n\n${text.stopOtherSessions}`) &&
        open() &&
        canStart(controls.status()) &&
        controls.limits().trim() === limits
    )
        controls.command('start');
}

function approveReconcile(win: Window, controls: StandaloneControls, open: () => boolean): void {
    if (controls.status() !== 'uncertain') return;
    const text = win.navigator.language.toLowerCase().startsWith('lv') ? lv : en;
    if (win.confirm(text.confirmReconcile) && open() && controls.status() === 'uncertain')
        controls.command('reconcile');
}

function editSetting(
    win: Window,
    controls: StandaloneControls,
    key: 'exposure' | 'exposureTarget',
    open: () => boolean,
): void {
    if (!controls.settings || !canStart(controls.status())) return;
    const text = win.navigator.language.toLowerCase().startsWith('lv') ? lv : en;
    const current = controls.settings.read()[key];
    const value = win.prompt(key === 'exposure' ? text.editExposurePrompt : text.editTargetPrompt, String(current));
    if (value === null) return;
    if (
        !/^\d+$/.test(value.trim()) ||
        !open() ||
        !canStart(controls.status()) ||
        !controls.settings.save(key, Number(value))
    )
        win.alert(text.invalidSetting);
}

export function loaderBase(source: string, devOrigin = DEV_ORIGIN): URL | null {
    try {
        const url = new URL(source);
        if (devOrigin && source === `${devOrigin}/loader.js`) return new URL('/', devOrigin);
        if (
            url.origin !== PAGES_ORIGIN ||
            !/^\/gurushots-auto-vote\/bookmarklet\/[a-zA-Z0-9._-]+\/loader\.js$/.test(url.pathname) ||
            url.search ||
            url.hash ||
            url.username ||
            url.password
        )
            return null;
        return new URL(PAGES_PATH, url.origin);
    } catch {
        return null;
    }
}

type PanelOptions = {
    win: Window;
    doc: Document;
    base: URL;
    hostOrigin: string;
    controls?: StandaloneControls;
    fallbackStatus?: 'unavailable' | 'pending-unavailable';
    capability?: string;
};

export function formatLimits(limits: ActiveLimits, language: string): string {
    const text = language.toLowerCase().startsWith('lv') ? lv : en;
    return [
        `${text.exposureLimit}: ${limits.exposure.join(', ')}`,
        `${text.targetLimit}: ${limits.target.join(', ')}`,
        `${text.finalExposureLimit}: ${limits.finalExposure.join(', ')}`,
        `${text.finalTargetLimit}: ${limits.finalTarget.join(', ')}`,
        `${text.finalWindowLimit}: ${limits.finalWindow.map((enabled) => (enabled ? text.yes : text.no)).join(', ')}`,
        `${text.finalDuration}: ${limits.finalWindowDuration.join(', ')}`,
        `${text.lastThreshold}: ${limits.lastMinuteThreshold.join(', ')}`,
        `${text.lastOnly}: ${limits.voteOnlyInLastMinute.map((enabled) => (enabled ? text.yes : text.no)).join(', ')}`,
        `${text.beforeFinal}: ${limits.voteBeforeFinalWindow.map((enabled) => (enabled ? text.yes : text.no)).join(', ')}`,
        `${text.beforeFinalLead}: ${limits.voteBeforeFinalWindowLeadMin.join(', ')}`,
        text.zeroTarget,
    ].join('\n');
}

export async function bootStandalone(win: Window, doc: Document, base: URL, hostOrigin: string): Promise<void> {
    const capability = DEV_CAPABILITY;
    if (win.location.origin !== hostOrigin || win.top !== win) return;
    const instances = win as Window & { [INSTANCE]?: () => void; angular?: SiteAngular };
    if (instances[INSTANCE]) {
        if (capability) return;
        instances[INSTANCE]();
        return;
    }
    if (doc.getElementById(FRAME_ID)) {
        if (capability) return;
        openPanel(win, doc, base, hostOrigin);
        return;
    }
    let cancelled = false;
    instances[INSTANCE] = () => {
        cancelled = true;
    };
    let runtime: Awaited<ReturnType<typeof import('./run/runtime').createStandaloneRuntime>> = null;
    try {
        const angular = instances.angular;
        if (angular && typeof angular.element === 'function') {
            const { createStandaloneRuntime } = require('./run/runtime') as typeof import('./run/runtime');
            runtime = await createStandaloneRuntime({ win, doc, angular });
        }
    } catch {
        runtime = null;
    }
    delete instances[INSTANCE];
    if (cancelled) {
        if (runtime) await runtime.controller.dispose();
        return;
    }
    let fallbackStatus: StandaloneStatus = 'pending-unavailable';
    if (!runtime) {
        try {
            if (readPendingState(win.localStorage) === 'clear') fallbackStatus = 'unavailable';
        } catch {
            // Storage access can be blocked before the pending-state reader receives it.
        }
    }
    const controls = runtime
        ? {
              ...runtime.controls((limits) => formatLimits(limits, win.navigator.language)),
              settings: { read: runtime.settings, save: runtime.setSetting },
          }
        : undefined;
    openStandalonePanel({
        win,
        doc,
        base,
        hostOrigin,
        controls,
        fallbackStatus: runtime ? undefined : fallbackStatus,
        capability,
    });
}

function createPanelMessages(
    frame: HTMLIFrameElement,
    base: URL,
    capability: string,
    initialStatus: () => StandaloneStatus | undefined,
    dispatch: (command: PanelCommand) => void,
) {
    let authenticated = !capability;
    const sendInit = (): void => {
        const status = initialStatus();
        // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- initialization goes only to the verified frame
        frame.contentWindow?.postMessage(status ? { type: 'init', status } : { type: 'init' }, base.origin);
    };
    const onMessage = (event: MessageEvent<unknown>): void => {
        if (!frame.contentWindow || event.origin !== base.origin || event.source !== frame.contentWindow) return;
        if (capability) {
            if (!isDevMessage(event.data, capability)) return;
            if (event.data.type === 'ready') {
                authenticated = true;
                sendInit();
            } else if (authenticated) dispatch(event.data.type);
            return;
        }
        if (isCommand(event.data)) dispatch(event.data.type);
    };
    const onLoad = (): void => {
        authenticated = !capability;
        if (capability) {
            // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- probe contains no secret and targets the panel origin
            frame.contentWindow?.postMessage({ type: 'probe' }, base.origin);
        } else sendInit();
    };
    return { onMessage, onLoad, isAuthenticated: () => authenticated };
}

export function openPanel(win: Window, doc: Document, base: URL, hostOrigin: string): void {
    openStandalonePanel({ win, doc, base, hostOrigin });
}

export function openStandalonePanel({
    win,
    doc,
    base,
    hostOrigin,
    controls,
    fallbackStatus,
    capability = DEV_CAPABILITY,
}: PanelOptions): void {
    if (win.location.origin !== hostOrigin || win.top !== win) return;
    const instances = win as Window & { [INSTANCE]?: () => void };
    if (instances[INSTANCE]) {
        instances[INSTANCE]();
        return;
    }
    const existing = doc.getElementById(FRAME_ID);
    if (existing) {
        existing.dispatchEvent(new Event('bookmarklet-close'));
        return;
    }
    const previous = doc.activeElement;
    const frame = doc.createElement('iframe');
    frame.id = FRAME_ID;
    frame.title = 'GuruShots Auto Vote';
    frame.referrerPolicy = 'no-referrer';
    frame.src = new URL('remote/', base).href;
    Object.assign(frame.style, {
        position: 'fixed',
        right: '16px',
        bottom: '16px',
        width: 'min(360px, calc(100vw - 32px))',
        height: 'min(540px, calc(100vh - 32px))',
        border: '0',
        zIndex: '2147483647',
        colorScheme: 'normal',
    });
    const subscription: { unsubscribe?: () => void } = {};
    let closing = false;
    let closed = false;
    let generation = 0;
    const finishClose = (): void => {
        if (closed || (controls && !controls.requestClose())) return;
        closed = true;
        observer.disconnect();
        win.removeEventListener('message', messages.onMessage);
        win.removeEventListener('pagehide', onPageHide);
        subscription.unsubscribe?.();
        delete instances[INSTANCE];
        frame.remove();
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
    const close = (): void => {
        if (closed) return;
        closing = true;
        generation++;
        controls?.command('stop');
        finishClose();
    };
    const observer = new MutationObserver((records) => {
        const removed = records.some((record) =>
            [...record.removedNodes].some((node) => node === frame || node.contains(frame)),
        );
        if (!removed || closed) return;
        close();
        if (!closed && !frame.isConnected) doc.body.append(frame);
    });
    const onPageHide = (): void => {
        generation++;
        controls?.command('stop');
    };
    const dispatchCommand = (command: PanelCommand): void => {
        if (command === 'close') close();
        else if (command === 'stop') {
            generation++;
            controls?.command('stop');
        } else if (!closing && controls) {
            const currentGeneration = generation;
            const open = () => !closing && generation === currentGeneration;
            if (command === 'start') approveStart(win, controls, open);
            else if (command === 'reconcile') approveReconcile(win, controls, open);
            else editSetting(win, controls, command === 'edit-exposure' ? 'exposure' : 'exposureTarget', open);
        }
        if (controls && !closed && messages.isAuthenticated()) {
            // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- status goes only to the Pages frame
            frame.contentWindow?.postMessage({ type: 'status', status: controls.status() }, base.origin);
        }
    };
    const messages = createPanelMessages(
        frame,
        base,
        capability,
        () => controls?.status() ?? fallbackStatus,
        dispatchCommand,
    );
    frame.addEventListener('bookmarklet-close', close);
    frame.addEventListener('load', messages.onLoad);
    win.addEventListener('message', messages.onMessage);
    win.addEventListener('pagehide', onPageHide);
    instances[INSTANCE] = close;
    try {
        doc.body.append(frame);
        observer.observe(doc.documentElement, { childList: true, subtree: true });
        subscription.unsubscribe = controls?.subscribe((status) => {
            // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- status goes only to the Pages frame
            if (messages.isAuthenticated()) frame.contentWindow?.postMessage({ type: 'status', status }, base.origin);
            if (closing && status !== 'starting' && status !== 'running' && status !== 'stopping') finishClose();
        });
    } catch (error) {
        observer.disconnect();
        win.removeEventListener('message', messages.onMessage);
        win.removeEventListener('pagehide', onPageHide);
        delete instances[INSTANCE];
        frame.remove();
        try {
            controls?.command('stop');
        } catch {
            // Preserve the setup error while attempting both cleanup actions.
        }
        try {
            controls?.requestClose();
        } catch {
            // Preserve the setup error.
        }
        throw error;
    }
}

const script = document.currentScript;
if (script instanceof HTMLScriptElement) {
    const base = loaderBase(script.src);
    script.remove();
    if (base) bootStandalone(window, document, base, HOST_ORIGIN).catch(() => {});
}
