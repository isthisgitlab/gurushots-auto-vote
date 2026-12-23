import { createBookmarkletLogs } from '../../src/ts/shells/bookmarklet/run/logs';
import { invalid } from '../helpers/invalid';
import type { GuiLogEntry } from '../../src/ts/core/logger/types';
import type { RawJsonStore } from '../../src/ts/core/types/stores';

function memory(): RawJsonStore {
    let raw: string | null = null;
    return {
        readRaw: () => raw,
        writeRaw: (value) => {
            raw = value;
        },
        updateNow: (update) => {
            const next = update(raw);
            if (next === null) return 'aborted';
            raw = next;
            return 'saved';
        },
    };
}

test('stores only fixed codes and sends the saved record to the stream', async () => {
    const store = memory();
    const emit = jest.fn<void, [GuiLogEntry]>();
    const logs = createBookmarkletLogs(emit, store);
    expect(logs.record('cycle-started')).toBe(true);
    expect(store.readRaw()).toContain('cycle-started');
    expect(emit).toHaveBeenCalledTimes(1);
    expect(await logs.handlers['get-log-backlog']()).toEqual([emit.mock.calls[0][0]]);
    expect(logs.exportText()).toContain('Voting cycle started.');
});

test('rejects malformed state and does not publish an unsaved entry', async () => {
    const store = memory();
    store.writeRaw('[{"seq":1,"at":1,"code":"cycle-started","secret":"value"}]');
    const emit = jest.fn<void, [GuiLogEntry]>();
    const logs = createBookmarkletLogs(emit, store);
    await expect(logs.handlers['get-log-backlog']()).rejects.toThrow();
    expect(() => logs.record('run-started')).toThrow();
    expect(emit).not.toHaveBeenCalled();
});

test('retains the newest thousand entries and drops expired entries', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
        const store = memory();
        const logs = createBookmarkletLogs(() => {}, store);
        for (let i = 0; i < 1001; i += 1) expect(logs.record('cycle-started')).toBe(true);
        expect(await logs.handlers['get-log-backlog']()).toHaveLength(1000);
        jest.setSystemTime(new Date('2026-01-09T00:00:00Z'));
        expect(await logs.handlers['get-log-backlog']()).toHaveLength(0);
        expect(logs.record('run-stopped')).toBe(true);
        expect(await logs.handlers['get-log-backlog']()).toHaveLength(1);
    } finally {
        jest.useRealTimers();
    }
});

test('does not emit when storage refuses a write', () => {
    const store = memory();
    store.updateNow = () => 'failed';
    const emit = jest.fn<void, [GuiLogEntry]>();
    const logs = createBookmarkletLogs(emit, store);
    expect(logs.record('mutation-confirmed')).toBe(false);
    expect(emit).not.toHaveBeenCalled();
});

test('opening and closing the viewer does not add records or accept free-form text', async () => {
    const store = memory();
    const emit = jest.fn<void, [GuiLogEntry]>();
    const logs = createBookmarkletLogs(emit, store);
    await expect(logs.handlers['start-log-stream']()).resolves.toEqual({ success: true });
    expect(logs.record(invalid('unrecognized message'))).toBe(false);
    await expect(logs.handlers['stop-log-stream']()).resolves.toEqual({ success: true });
    await expect(logs.handlers['get-log-backlog']()).resolves.toEqual([]);
    expect(emit).not.toHaveBeenCalled();
});
