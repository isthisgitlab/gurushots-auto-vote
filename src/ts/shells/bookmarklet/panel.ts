import { bookmarkletStandalone as en } from '../../core/translations/english';
import { bookmarkletStandalone as lv } from '../../core/translations/latvian';
import { canStart, isPanelMessage } from './messages';
import type { PanelCommand, StandaloneStatus } from './messages';

declare const __BOOKMARKLET_DEV_CAPABILITY__: string;
const DEV_CAPABILITY = typeof __BOOKMARKLET_DEV_CAPABILITY__ === 'string' ? __BOOKMARKLET_DEV_CAPABILITY__ : '';

const HOST_ORIGIN = 'https://gurushots.com';

export function startPanel(win: Window, doc: Document, hostOrigin: string, capability = DEV_CAPABILITY): void {
    if (win.parent === win) return;
    let initialized = false;
    let updateStatus: ((status: StandaloneStatus) => void) | undefined;
    const onMessage = (event: MessageEvent<unknown>): void => {
        if (event.origin !== hostOrigin || event.source !== win.parent) return;
        if (
            capability &&
            event.data &&
            typeof event.data === 'object' &&
            Object.keys(event.data).length === 1 &&
            'type' in event.data &&
            event.data.type === 'probe'
        ) {
            // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- proof goes only to the verified GuruShots parent
            win.parent.postMessage({ type: 'ready', capability }, hostOrigin);
            return;
        }
        if (!isPanelMessage(event.data)) return;
        if (event.data.type === 'status') {
            if (initialized) updateStatus?.(event.data.status);
            return;
        }
        if (initialized) return;
        const root = doc.getElementById('root');
        if (!root) return;
        initialized = true;
        updateStatus = mountControls(win, doc, root, hostOrigin, capability);
        if (event.data.status) updateStatus(event.data.status);
    };
    win.addEventListener('message', onMessage);
}

function mountControls(
    win: Window,
    doc: Document,
    root: HTMLElement,
    hostOrigin: string,
    capability: string,
): (status: StandaloneStatus) => void {
    const isLatvian = win.navigator.language.toLowerCase().startsWith('lv');
    const text = isLatvian ? lv : en;
    doc.documentElement.lang = isLatvian ? 'lv' : 'en';
    const heading = doc.createElement('h1');
    heading.className = 'text-lg font-semibold';
    heading.textContent = text.title;
    const status = doc.createElement('p');
    status.setAttribute('role', 'status');
    status.textContent = text.reinstall;
    const limits = doc.createElement('p');
    limits.textContent = text.limits;
    const send = (type: PanelCommand): void => {
        // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- commands go only to the verified GuruShots parent
        win.parent.postMessage(capability ? { type, capability } : { type }, hostOrigin);
    };
    const button = (label: string, command: PanelCommand): HTMLButtonElement => {
        const element = doc.createElement('button');
        element.type = 'button';
        element.className = 'btn btn-sm';
        element.textContent = label;
        element.addEventListener('click', () => {
            if (command === 'start') updateStatus('starting');
            send(command);
        });
        return element;
    };
    const start = button(text.start, 'start');
    const stop = button(text.stop, 'stop');
    const reconcile = button(text.reconcile, 'reconcile');
    const editExposure = button(text.editExposure, 'edit-exposure');
    const editTarget = button(text.editTarget, 'edit-target');
    const close = button(text.close, 'close');
    start.disabled = true;
    stop.disabled = true;
    reconcile.hidden = true;
    editExposure.disabled = true;
    editTarget.disabled = true;
    const updateStatus = (state: StandaloneStatus): void => {
        status.textContent = text[state];
        start.disabled = !canStart(state);
        start.hidden = state === 'pending-unavailable';
        stop.disabled = state !== 'starting' && state !== 'running' && state !== 'stopping';
        reconcile.hidden = state !== 'uncertain';
        editExposure.disabled = !canStart(state);
        editTarget.disabled = !canStart(state);
        editExposure.hidden = state === 'pending-unavailable';
        editTarget.hidden = state === 'pending-unavailable';
        const pairingBlocked =
            state === 'starting' ||
            state === 'running' ||
            state === 'stopping' ||
            state === 'uncertain' ||
            state === 'pending-unavailable';
        link.hidden = state === 'pending-unavailable';
        if (pairingBlocked) {
            link.removeAttribute('href');
            link.setAttribute('aria-disabled', 'true');
            link.tabIndex = -1;
        } else {
            link.href = new URL('../control/', win.location.href).href;
            link.removeAttribute('aria-disabled');
            link.removeAttribute('tabindex');
        }
        remoteHelp.textContent = pairingBlocked ? text.remoteWait : text.remoteHelp;
    };
    const remoteHelp = doc.createElement('p');
    remoteHelp.textContent = text.remoteHelp;
    const link = doc.createElement('a');
    link.href = new URL('../control/', win.location.href).href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.className = 'link';
    link.textContent = text.remote;
    root.className = 'flex min-h-screen flex-col items-start gap-2 bg-base-100 p-4 text-base-content';
    root.replaceChildren(
        heading,
        status,
        limits,
        start,
        stop,
        reconcile,
        editExposure,
        editTarget,
        ...(!capability ? [remoteHelp, link] : []),
        close,
    );
    close.focus();
    return updateStatus;
}

startPanel(window, document, HOST_ORIGIN);
