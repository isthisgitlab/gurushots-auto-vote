import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../react/pages/App';
import { Modal } from '../../react/components/ui/Modal';
import { parsePairingLink } from '../../core/remote/pairingKey';
import { classifyRemoteOperation } from '../../core/remote/allowlist';
import { createTrysteroTransport } from '../../core/remote/trystero';
import {
    remoteConnectionState,
    setRemoteConnectionState,
    subscribeRemoteConnectionState,
} from '../../core/remote/connectionState';
import { installPhoneRemoteMode } from '../../core/remote/phoneMode';
import { rendererTranslator } from '../../core/translations/renderer';
import { installStandalonePeerBridge } from './bridge/peer';
import { createAnnouncements } from './announcements';
import type { RemoteTransport } from '../../core/remote/relays';

export function BookmarkletControl() {
    const [link, setLink] = useState('');
    const [error, setError] = useState('');
    const [phase, setPhase] = useState<'pair' | 'connecting' | 'active'>('pair');
    const [transport, setTransport] = useState<RemoteTransport | null>(null);
    const [confirming, setConfirming] = useState(false);
    const [announcement, setAnnouncement] = useState('');
    const session = useRef(0);
    const setup = useRef<AbortController | null>(null);
    const dispose = useRef<(() => void) | null>(null);
    const confirmation = useRef<((approved: boolean) => void) | null>(null);
    const t = (key: string) => rendererTranslator.t(`bookmarkletControl.${key}`);

    const answer = (approved: boolean) => {
        const resolve = confirmation.current;
        confirmation.current = null;
        setConfirming(false);
        resolve?.(approved);
    };
    const confirmSpend = (): Promise<boolean> => {
        if (confirmation.current) return Promise.resolve(false);
        setConfirming(true);
        return new Promise((resolve) => {
            confirmation.current = resolve;
        });
    };
    const forget = () => {
        session.current++;
        setup.current?.abort();
        setup.current = null;
        answer(false);
        dispose.current?.();
        dispose.current = null;
        setTransport(null);
        setLink('');
        setError('');
        setAnnouncement('');
        setPhase('pair');
    };
    useEffect(() => {
        const onHide = () => forget();
        const onShow = (event: PageTransitionEvent) => {
            if (event.persisted) forget();
        };
        window.addEventListener('pagehide', onHide);
        window.addEventListener('pageshow', onShow);
        return () => {
            window.removeEventListener('pagehide', onHide);
            window.removeEventListener('pageshow', onShow);
            forget();
        };
    }, []);

    const pair = async () => {
        const key = parsePairingLink(link);
        setLink('');
        if (key === null) {
            setError(t('invalid'));
            return;
        }
        const current = ++session.current;
        const controller = new AbortController();
        setup.current = controller;
        setError('');
        setPhase('connecting');
        setRemoteConnectionState('connecting');
        try {
            const joined = await createTrysteroTransport({ key, role: 'phone', signal: controller.signal });
            if (session.current !== current) {
                await joined.leave();
                return;
            }
            const raw = joined;
            const subscriptions: (() => void)[] = [];
            let closeBridge: (() => void) | null = null;
            dispose.current = () => {
                for (const unsubscribe of subscriptions) unsubscribe();
                if (closeBridge) closeBridge();
                else void raw.leave().catch(() => undefined);
            };
            let connectionGeneration = 0;
            const announcements = createAnnouncements(raw, () => session.current === current, setAnnouncement);
            subscriptions.push(
                subscribeRemoteConnectionState((state) => {
                    if (state !== 'connected') {
                        connectionGeneration++;
                        answer(false);
                        announcements.lost();
                    }
                }),
            );
            const guarded: RemoteTransport & { approveRemoteCommand: () => Promise<() => boolean> } = {
                ...raw,
                approveRemoteCommand: async () => {
                    const generation = connectionGeneration;
                    const approved = await confirmSpend();
                    return () =>
                        approved &&
                        session.current === current &&
                        generation === connectionGeneration &&
                        remoteConnectionState() === 'connected';
                },
                // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- the paired desktop transport
                send: announcements.send,
            };
            subscriptions.push(raw.onMessage(announcements.receive));
            closeBridge = installStandalonePeerBridge(raw, {
                confirm: async (channel) => {
                    if (classifyRemoteOperation(channel) === 'read') return () => true;
                    const generation = connectionGeneration;
                    const approved = await confirmSpend();
                    return () =>
                        approved &&
                        session.current === current &&
                        generation === connectionGeneration &&
                        remoteConnectionState() === 'connected';
                },
                started: announcements.started,
                settled: announcements.settled,
            });
            setTransport(guarded);
            setPhase('active');
        } catch {
            if (session.current !== current) return;
            if (dispose.current) {
                dispose.current();
                dispose.current = null;
            }
            setError(t('failed'));
            setPhase('pair');
        } finally {
            if (setup.current === controller) setup.current = null;
        }
    };

    return (
        <>
            <header className="p-4 flex gap-3 items-center">
                <h1 className="font-bold">{t('title')}</h1>
                {phase !== 'pair' && (
                    <button className="btn btn-outline btn-sm" onClick={forget}>
                        {t('forget')}
                    </button>
                )}
            </header>
            {phase === 'pair' && (
                <main className="p-4 space-y-3">
                    <p>{t('instructions')}</p>
                    <p>{t('reset')}</p>
                    <label className="block" htmlFor="pairing-link">
                        {t('label')}
                    </label>
                    <input
                        id="pairing-link"
                        className="input input-bordered w-full"
                        value={link}
                        onChange={(event) => setLink(event.currentTarget.value)}
                    />
                    <button
                        className="btn btn-primary"
                        onClick={() => {
                            void pair();
                        }}
                    >
                        {t('pair')}
                    </button>
                    {error && <p role="alert">{error}</p>}
                </main>
            )}
            {phase === 'connecting' && (
                <p role="status" className="p-4">
                    {t('connecting')}
                </p>
            )}
            {phase === 'active' && transport && <App remoteTransport={transport} />}
            <p role="status" aria-live="polite">
                {announcement}
            </p>
            <Modal isOpen={confirming} onClose={() => answer(false)} title={t('confirmTitle')}>
                <p>{t('confirmBody')}</p>
                <div className="flex gap-2 mt-4">
                    <button className="btn" onClick={() => answer(false)}>
                        {t('cancel')}
                    </button>
                    <button className="btn btn-primary" onClick={() => answer(true)}>
                        {t('approve')}
                    </button>
                </div>
            </Modal>
        </>
    );
}

export function mountBookmarkletControl(): void {
    installPhoneRemoteMode({ hideHomeScreenHint: true });
    const language = navigator.language.toLowerCase().startsWith('lv') ? 'lv' : 'en';
    rendererTranslator.setCurrentLanguage(language);
    document.documentElement.lang = language;
    const root = document.getElementById('root');
    if (root) createRoot(root).render(<BookmarkletControl />);
}
