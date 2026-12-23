/**
 * LogsModal — the in-app log viewer that gives the Capacitor (Android) build a
 * live log view (Electron uses a dedicated menu window). Verifies it renders
 * only when open and shows the empty state + connection status. The test mock's
 * t() returns the key, so assertions match translation keys; the global
 * window.api mock makes useLogStream resolve with an empty backlog.
 */
import { render, screen, fireEvent, waitFor } from './helpers/test-utils';
import { RendererEnvironmentProvider } from '@/contexts/RendererEnvironment';
import { LogsModal } from '@/components/app/LogsModal';

describe('LogsModal', () => {
    test('renders nothing when closed', () => {
        render(<LogsModal isOpen={false} onClose={() => {}} />);
        expect(screen.queryByText('logs.title')).toBeNull();
    });

    test('renders the title, status, and empty state when open', () => {
        render(<LogsModal isOpen onClose={() => {}} />);
        expect(screen.getByText('logs.title')).toBeTruthy();
        expect(screen.getByText('logs.status')).toBeTruthy();
        expect(screen.getByText('logs.empty')).toBeTruthy();
    });
    test('embedded export is unavailable after the account changes', () => {
        const surface = document.createElement('div');
        const portal = document.createElement('div');
        surface.append(portal);
        document.body.append(surface);
        const create = jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
        try {
            render(
                <RendererEnvironmentProvider
                    environment={{ surface, portal, scroll: surface, isAccountReady: () => false }}
                >
                    <LogsModal isOpen onClose={() => {}} />
                </RendererEnvironmentProvider>,
            );
            const button = portal.querySelector('button[class*="btn-sm"]');
            expect(button).not.toBeNull();
            const exportButton = Array.from(portal.querySelectorAll('button')).find(
                (item) => item.textContent === 'logs.export',
            );
            expect(exportButton).toBeDefined();
            fireEvent.click(exportButton!);
            expect(create).not.toHaveBeenCalled();
        } finally {
            create.mockRestore();
            surface.remove();
        }
    });

    test.each([true, undefined])('embedded export downloads the current log (readiness: %s)', async (ready) => {
        const surface = document.createElement('div');
        const portal = document.createElement('div');
        surface.append(portal);
        document.body.append(surface);
        jest.mocked(window.api.getLogBacklog).mockResolvedValueOnce([
            {
                seq: 1,
                timestamp: '2026-01-01T10:00:00.000Z',
                level: 'INFO',
                context: 'APP',
                category: 'voting',
                message: 'Voting started.',
                data: null,
            },
        ]);
        const create = jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
        const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
            this: HTMLAnchorElement,
        ) {
            expect(this.download).toBe('gurushots-logs.txt');
            expect(this.href).toBe('blob:test');
        });
        try {
            render(
                <RendererEnvironmentProvider
                    environment={{ surface, portal, scroll: surface, isAccountReady: ready ? () => ready : undefined }}
                >
                    <LogsModal isOpen onClose={() => {}} />
                </RendererEnvironmentProvider>,
            );
            await waitFor(() => expect(portal.textContent).toContain('Voting started.'));
            const button = Array.from(portal.querySelectorAll('button')).find(
                (item) => item.textContent === 'logs.export',
            );
            if (!button) throw new Error('Missing export button');
            fireEvent.click(button);
            expect(click).toHaveBeenCalledTimes(1);
            const blob = create.mock.calls[0][0];
            if (!(blob instanceof Blob)) throw new Error('Missing log file');
            expect(await blob.text()).toBe('2026-01-01T10:00:00.000Z Voting started.');
            await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:test'));
        } finally {
            click.mockRestore();
            revoke.mockRestore();
            create.mockRestore();
            surface.remove();
        }
    });
});
