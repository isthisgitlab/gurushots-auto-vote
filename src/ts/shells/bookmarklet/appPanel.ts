import { markPlatformKind, platformKind } from '../../core/platform/kind';
import { installRendererApi } from '../../react/api/ipc';
import { mountApp } from '../../react/pages/App';
import type { WindowApi } from '../../core/types/ipc';

type AppPanelOptions = {
    doc: Document;
    api: WindowApi;
    css: string;
    closeLabel: string;
    confirmStart?(): Promise<boolean>;
    onCadenceDelay(): Promise<void>;
    reconcileLabel?: string;
    onReconcile?(): void;
    isAccountReady(): boolean;
    onClose(): void;
};

/** Mount the signed app in a surface that owns its styles, scrolling and dialogs. */
export function mountBookmarkletApp({
    doc,
    api,
    css,
    closeLabel,
    confirmStart,
    onCadenceDelay,
    reconcileLabel,
    onReconcile,
    isAccountReady,
    onClose,
}: AppPanelOptions) {
    const [host, surface, container, portal] = Array.from({ length: 4 }, () => doc.createElement('div'));
    const close = doc.createElement('button');
    close.type = 'button';
    close.textContent = closeLabel;
    close.className = 'btn btn-sm';
    close.addEventListener('click', onClose);
    surface.className = 'bg-base-100 text-base-content h-full overflow-auto';
    const reconcile = doc.createElement('button');
    reconcile.type = 'button';
    reconcile.textContent = reconcileLabel ?? '';
    reconcile.className = 'btn btn-sm';
    reconcile.hidden = true;
    if (onReconcile) reconcile.addEventListener('click', onReconcile);
    surface.append(close, reconcile, container, portal);
    Object.assign(host.style, {
        position: 'fixed',
        inset: '16px',
        zIndex: '2147483647',
    });
    const shadow = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [sheet];
    shadow.append(surface);

    const previousFocus = doc.activeElement;
    const previousKind = platformKind();
    const restoreApi = installRendererApi(api);
    markPlatformKind('web');
    const restore = (): void => {
        restoreApi();
        markPlatformKind(previousKind);
        host.remove();
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
    };
    try {
        doc.body.append(host);
        const root = mountApp(container, undefined, undefined, {
            surface,
            portal,
            scroll: surface,
            isAccountReady,
            confirmStart,
            onCadenceDelay,
        });
        let disposed = false;
        return {
            host,
            setPendingAction: (pending: boolean) => {
                reconcile.hidden = !pending;
            },
            dispose: () => {
                if (disposed) return;
                disposed = true;
                try {
                    root.unmount();
                } finally {
                    restore();
                }
            },
        };
    } catch (error) {
        restore();
        throw error;
    }
}
