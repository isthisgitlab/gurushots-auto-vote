import { isPlainObject } from '../../../core/plainObject';
import type { GuiLogEntry } from '../../../core/logger/types';
import type { RawJsonStore } from '../../../core/types/stores';

const messages = {
    'run-started': 'Voting started.',
    'run-stopped': 'Voting stopped.',
    'cycle-started': 'Voting cycle started.',
    'cycle-completed': 'Voting cycle completed.',
    'cycle-delayed': 'Voting ran late. Some deadlines may have passed.',
    'cycle-failed': 'Voting cycle failed.',
    'mutation-confirmed': 'Action confirmed.',
    'mutation-blocked': 'Action blocked.',
    'mutation-uncertain': 'Action outcome is uncertain.',
    'mutation-unavailable': 'Action unavailable.',
} as const;
export type BookmarkletLogCode = keyof typeof messages;
type RecordEntry = { seq: number; at: number; code: BookmarkletLogCode };
const limit = 1000;
const retention = 7 * 24 * 60 * 60 * 1000;

function parse(raw: string | null): RecordEntry[] {
    if (raw === null) return [];
    const value: unknown = JSON.parse(raw);
    if (
        !Array.isArray(value) ||
        value.length > limit ||
        value.some(
            (entry) =>
                !isPlainObject(entry) ||
                Object.keys(entry).sort().join(',') !== 'at,code,seq' ||
                typeof entry.seq !== 'number' ||
                !Number.isSafeInteger(entry.seq) ||
                entry.seq < 1 ||
                typeof entry.at !== 'number' ||
                !Number.isSafeInteger(entry.at) ||
                entry.at < 0 ||
                entry.at > 8640000000000000 ||
                typeof entry.code !== 'string' ||
                !Object.hasOwn(messages, entry.code),
        )
    )
        throw new Error('Invalid log store');
    return value as RecordEntry[];
}

function display(entry: RecordEntry): GuiLogEntry {
    return {
        seq: entry.seq,
        timestamp: new Date(entry.at).toISOString(),
        level:
            entry.code === 'cycle-delayed' || entry.code.endsWith('failed') || entry.code.endsWith('uncertain')
                ? 'WARN'
                : 'INFO',
        context: 'APP',
        category: 'voting',
        message: messages[entry.code],
    };
}

/** Call after the bookmarklet platform is installed and under its account lease. */
export function createBookmarkletLogs(emit: (entry: GuiLogEntry) => void, store?: RawJsonStore) {
    const target =
        store ??
        (require('../../../core/settings/storage') as typeof import('../../../core/settings/storage')).createJsonStore({
            fileName: 'bookmarkletLogs.json',
            prefKey: 'gs_bookmarklet_logs',
        });
    const backlog = () =>
        parse(target.readRaw())
            .filter((entry) => entry.at >= Date.now() - retention)
            .map(display);
    const record = (code: BookmarkletLogCode): boolean => {
        if (!Object.hasOwn(messages, code)) return false;
        let written: RecordEntry | undefined;
        const result = target.updateNow?.((raw) => {
            const all = parse(raw);
            const at = Date.now();
            written = { seq: (all.at(-1)?.seq ?? 0) + 1, at, code };
            return JSON.stringify([...all.filter((entry) => entry.at >= at - retention), written].slice(-limit));
        });
        if (result !== 'saved' || !written) return false;
        emit(display(written));
        return true;
    };
    return {
        record,
        handlers: {
            'get-log-backlog': async () => backlog(),
            'start-log-stream': async () => ({ success: true as const }),
            'stop-log-stream': async () => ({ success: true as const }),
        },
        exportText: () =>
            backlog()
                .map((entry) => `${entry.timestamp} ${entry.message}`)
                .join('\n'),
    };
}
