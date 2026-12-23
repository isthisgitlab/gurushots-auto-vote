/** @jest-environment @happy-dom/jest-environment */
import { markPlatformKind, platformKind } from '../../src/ts/core/platform/kind';
import { installRendererApi } from '../../src/ts/react/api/ipc';
import { mountApp } from '../../src/ts/react/pages/App';
import { mountBookmarkletApp } from '../../src/ts/shells/bookmarklet/appPanel';
import { invalid } from '../helpers/invalid';

jest.mock('../../src/ts/react/api/ipc', () => ({ installRendererApi: jest.fn() }));
jest.mock('../../src/ts/react/pages/App', () => ({ mountApp: jest.fn() }));

const makeOptions = () => ({
    doc: document,
    api: invalid<Parameters<typeof installRendererApi>[0]>({}),
    css: 'button { color: red }',
    closeLabel: 'Close',
    reconcileLabel: 'Check pending action',
    onCadenceDelay: jest.fn(async () => {}),
    isAccountReady: () => true,
    onClose: jest.fn(),
});

afterEach(() => {
    document.body.replaceChildren();
    markPlatformKind('electron');
    jest.clearAllMocks();
});

test('the private surface owns its controls and restores the host after it is closed', () => {
    const previous = document.createElement('button');
    document.body.append(previous);
    previous.focus();
    markPlatformKind('capacitor');
    const restoreApi = jest.fn();
    const unmount = jest.fn();
    jest.mocked(installRendererApi).mockReturnValue(restoreApi);
    jest.mocked(mountApp).mockReturnValue(invalid({ unmount }));
    const options = { ...makeOptions(), onReconcile: jest.fn() };

    const panel = mountBookmarkletApp(options);
    const environment = jest.mocked(mountApp).mock.calls[0][3]!;
    const [close, reconcile] = Array.from(environment.surface.querySelectorAll('button'));
    expect(platformKind()).toBe('web');
    expect(panel.host.shadowRoot).toBeNull();
    expect(environment.portal.parentElement).toBe(environment.surface);
    expect(environment.onCadenceDelay).toBe(options.onCadenceDelay);
    expect(reconcile.hidden).toBe(true);
    panel.setPendingAction(true);
    expect(reconcile.hidden).toBe(false);
    reconcile.click();
    expect(options.onReconcile).toHaveBeenCalledTimes(1);
    close.click();
    expect(options.onClose).toHaveBeenCalledTimes(1);

    panel.dispose();
    panel.dispose();
    expect(unmount).toHaveBeenCalledTimes(1);
    expect(restoreApi).toHaveBeenCalledTimes(1);
    expect(panel.host.isConnected).toBe(false);
    expect(document.activeElement).toBe(previous);
    expect(platformKind()).toBe('capacitor');
});

test('an attachment failure removes the surface and restores the renderer bridge', () => {
    const previous = document.createElement('button');
    document.body.append(previous);
    previous.focus();
    const restoreApi = jest.fn();
    jest.mocked(installRendererApi).mockReturnValue(restoreApi);
    jest.mocked(mountApp).mockImplementationOnce(() => {
        previous.remove();
        throw new Error('render failed');
    });

    expect(() => mountBookmarkletApp({ ...makeOptions(), reconcileLabel: undefined })).toThrow('render failed');
    expect(restoreApi).toHaveBeenCalledTimes(1);
    expect(document.body.children).toHaveLength(0);
    expect(platformKind()).toBe('electron');
});
