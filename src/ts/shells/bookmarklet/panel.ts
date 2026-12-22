const HOST_ORIGIN = 'https://gurushots.com';

export function startPanel(win: Window, doc: Document, hostOrigin: string): void {
    if (win.parent === win) return;
    const onMessage = (event: MessageEvent<unknown>): void => {
        if (
            event.origin !== hostOrigin ||
            event.source !== win.parent ||
            !event.data ||
            typeof event.data !== 'object' ||
            Object.keys(event.data).length !== 1 ||
            !('type' in event.data) ||
            event.data.type !== 'init'
        )
            return;
        const root = doc.getElementById('root');
        if (!root) return;
        win.removeEventListener('message', onMessage);
        const lv = win.navigator.language.toLowerCase().startsWith('lv');
        doc.documentElement.lang = lv ? 'lv' : 'en';
        const heading = doc.createElement('h1');
        heading.className = 'text-lg font-semibold';
        heading.textContent = lv ? 'Attālinātā piekļuve' : 'Remote access';
        const link = doc.createElement('a');
        link.href = new URL('../control/', win.location.href).href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'btn btn-primary';
        link.textContent = lv ? 'Atvērt attālināto piekļuvi' : 'Open Remote access';
        const direct = doc.createElement('a');
        direct.href = link.href;
        direct.target = '_top';
        direct.rel = 'noreferrer';
        direct.className = 'link text-sm';
        direct.textContent = lv ? 'Atvērt šajā cilnē' : 'Open in this tab';
        const close = doc.createElement('button');
        close.type = 'button';
        close.className = 'btn btn-ghost';
        close.textContent = lv ? 'Aizvērt' : 'Close';
        close.addEventListener('click', () => {
            // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- close can go only to the verified GuruShots parent
            win.parent.postMessage({ type: 'close' }, hostOrigin);
        });
        root.className = 'flex min-h-screen flex-col items-start gap-3 bg-base-100 p-4 text-base-content';
        root.replaceChildren(heading, link, direct, close);
        close.focus();
    };
    win.addEventListener('message', onMessage);
}

startPanel(window, document, HOST_ORIGIN);
