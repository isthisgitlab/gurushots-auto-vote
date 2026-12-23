import { useRendererEnvironment } from '@/contexts/RendererEnvironment';
import { useTranslation } from '@/contexts/TranslationContext';
import { Modal } from '@/components/ui/Modal';
import { useLogStream } from '@/hooks/useLogStream';
import { LogViewerBody } from '@/components/logs/LogViewerBody';
import { ConnectionBadge } from '@/components/ui/StatusBadge';

/**
 * Live log viewer body. A separate component so useLogStream only subscribes while the
 * modal is open: Modal renders null when closed, so this never mounts (and
 * never holds a stream subscription / backlog) until the user opens the viewer.
 */
function LogsViewer() {
    const { t } = useTranslation();
    const { entries, connected } = useLogStream();
    const environment = useRendererEnvironment();
    const embedded = environment !== null;
    const exportLogs = () => {
        if (environment?.isAccountReady && !environment.isAccountReady()) return;
        const text = entries
            .slice()
            .reverse()
            .map((entry) => `${entry.timestamp} ${entry.message}`)
            .join('\n');
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'gurushots-logs.txt';
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(url), 0);
    };

    return (
        <div className="space-y-2">
            <div className="flex items-center justify-end gap-2">
                {embedded && (
                    <button type="button" className="btn btn-sm" onClick={exportLogs}>
                        {t('logs.export')}
                    </button>
                )}
                <span className="text-sm">{t('logs.status')}</span>
                <ConnectionBadge connected={connected} />
            </div>
            <LogViewerBody entries={entries} heightClass="h-[60vh]" />
        </div>
    );
}

/**
 * In-app log viewer. The dedicated Logs window only exists on Electron (opened
 * from the application menu). The Capacitor (Android) build has a single
 * WebView and no menu, so this modal gives it the same live log view. Reached
 * from the Navbar's Logs button, which is itself Capacitor-gated.
 */
export function LogsModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
    const { t } = useTranslation();

    return (
        <Modal isOpen={isOpen} onClose={onClose} title={t('logs.title')} size="xl">
            <LogsViewer />
        </Modal>
    );
}
