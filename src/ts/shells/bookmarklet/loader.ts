const PAGES_ORIGIN = 'https://isthisgitlab.github.io';
const PAGES_PATH = '/gurushots-auto-vote/bookmarklet/';
const HOST_ORIGIN = 'https://gurushots.com';
const FRAME_ID = 'gurushots-auto-vote-bookmarklet';

export function loaderBase(source: string): URL | null {
    try {
        const url = new URL(source);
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

export function openPanel(win: Window, doc: Document, base: URL, hostOrigin: string): void {
    if (win.location.origin !== hostOrigin || win.top !== win) return;
    const existing = doc.getElementById(FRAME_ID);
    if (existing) {
        existing.dispatchEvent(new Event('bookmarklet-close'));
        return;
    }
    const previous = doc.activeElement;
    const frame = doc.createElement('iframe');
    frame.id = FRAME_ID;
    frame.title = 'GuruShots Remote access';
    frame.referrerPolicy = 'no-referrer';
    frame.src = new URL('remote/', base).href;
    Object.assign(frame.style, {
        position: 'fixed',
        right: '16px',
        bottom: '16px',
        width: 'min(360px, calc(100vw - 32px))',
        height: '260px',
        border: '0',
        zIndex: '2147483647',
        colorScheme: 'normal',
    });
    const close = (): void => {
        win.removeEventListener('message', onMessage);
        frame.remove();
        if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
    const onMessage = (event: MessageEvent<unknown>): void => {
        if (
            !frame.contentWindow ||
            event.origin !== base.origin ||
            event.source !== frame.contentWindow ||
            !event.data ||
            typeof event.data !== 'object' ||
            Object.keys(event.data).length !== 1 ||
            !('type' in event.data) ||
            event.data.type !== 'close'
        )
            return;
        close();
    };
    frame.addEventListener('bookmarklet-close', close);
    frame.addEventListener('load', () => {
        // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- initialization goes only to the Pages origin and this frame
        frame.contentWindow?.postMessage({ type: 'init' }, base.origin);
    });
    win.addEventListener('message', onMessage);
    doc.body.append(frame);
}

const script = document.currentScript;
if (script instanceof HTMLScriptElement) {
    const base = loaderBase(script.src);
    script.remove();
    if (base) openPanel(window, document, base, HOST_ORIGIN);
}
