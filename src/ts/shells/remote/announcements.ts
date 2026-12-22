import { classifyRemoteOperation } from '../../core/remote/allowlist';
import { remoteHostPeerId } from '../../core/remote/connectionState';
import { parsePeerMessage } from '../../core/remote/protocol';
import { isPlainObject } from '../../core/plainObject';
import { rendererTranslator } from '../../core/translations/renderer';
import type { RemoteTransport } from '../../core/remote/relays';

export const createAnnouncements = (raw: RemoteTransport, active: () => boolean, show: (text: string) => void) => {
    let sequence = 0;
    let pending: string | null = null;
    const text = (key: string) => rendererTranslator.t(`bookmarkletControl.${key}`);
    const unclear = () => show(rendererTranslator.t('errors.remoteSpendUnclear'));
    return {
        lost: () => {
            if (pending !== null) {
                pending = null;
                unclear();
            }
        },
        send: async (message: unknown, target?: string) => {
            const parsed = parsePeerMessage(message);
            if (parsed?.t === 'autovote-command') {
                if (!active()) throw new Error(text('cancelled'));
                pending = parsed.requestId;
                show(text('pending'));
            }
            try {
                // oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- this sends through the paired desktop transport
                return await raw.send(message, target);
            } catch (error) {
                if (parsed?.t === 'autovote-command' && pending === parsed.requestId) {
                    pending = null;
                    unclear();
                }
                throw error;
            }
        },
        receive: (peer: string, message: unknown) => {
            const parsed = parsePeerMessage(message);
            if (peer === remoteHostPeerId() && parsed?.t === 'autovote-state' && parsed.ack?.requestId === pending) {
                pending = null;
                show(parsed.ack.outcome === 'ran' ? text('acknowledged') : rendererTranslator.t('errors.actionFailed'));
            }
        },
        started: (channel: string) => {
            const token = ++sequence;
            if (classifyRemoteOperation(channel) !== 'read') {
                pending = `invoke:${token}`;
                show(text('pending'));
            }
            return token;
        },
        settled: (channel: string, token: number, result: unknown) => {
            if (active() && classifyRemoteOperation(channel) !== 'read' && pending === `invoke:${token}`) {
                pending = null;
                if (isPlainObject(result) && result.success === false && typeof result.error === 'string')
                    show(result.error);
                else if (result === false || result === undefined) show(rendererTranslator.t('errors.actionFailed'));
                else show(text('acknowledged'));
            }
        },
    };
};
