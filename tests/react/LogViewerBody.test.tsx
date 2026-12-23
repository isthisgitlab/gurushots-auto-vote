/**
 * Tests for the shared LogViewerBody (components/logs/LogViewerBody) —
 * the terminal-style log list used by the Logs page and LogsModal.
 */

import { act, render, screen, waitFor } from './helpers/test-utils';
import { fireSettingsChanged, mockApi } from './helpers/setup';
import { LogViewerBody } from '@/components/logs/LogViewerBody';
import type { LogLine } from '@/components/logs/LogEntry';
import * as logSafe from '../../src/ts/core/format/logSafe';

jest.mock('../../src/ts/core/format/logSafe', () => ({
    __esModule: true,
    ...jest.requireActual<typeof logSafe>('../../src/ts/core/format/logSafe'),
}));

const entry = (message: string, over: Partial<LogLine> = {}): LogLine => ({
    timestamp: '2026-01-01 12:00:00',
    level: 'INFO',
    context: 'GUI',
    category: 'general',
    message,
    ...over,
});

describe('LogViewerBody', () => {
    test('renders the empty state when there are no entries', () => {
        render(<LogViewerBody entries={[]} heightClass="h-[600px]" />);
        expect(screen.getByText('logs.empty')).toBeTruthy();
    });

    test('renders one LogEntry per entry', () => {
        const { container } = render(
            <LogViewerBody entries={[entry('first line'), entry('second line')]} heightClass="h-[60vh]" />,
        );
        expect(container.querySelectorAll('.log-entry')).toHaveLength(2);
        expect(screen.getByText('First line')).toBeTruthy();
        expect(screen.getByText('Second line')).toBeTruthy();
    });

    test('retains and formats log rows only when their entry or language changes', async () => {
        mockApi.getSetting.mockResolvedValueOnce('en');
        const format = jest.spyOn(logSafe, 'sentenceCaseLogMessage');
        try {
            const retained = entry('ℹ️ Invalid timestamp provided', { seq: 2 });
            const withoutSequence = entry('Message without sequence');
            const oldest = entry('Oldest message', { seq: 1 });
            const newest = entry('Newest message', { seq: 3 });
            const { rerender } = render(
                <LogViewerBody entries={[withoutSequence, retained, oldest]} heightClass="h-[60vh]" />,
            );
            await waitFor(() => expect(screen.getByText('Invalid timestamp provided')).toBeTruthy());
            const messageNode = screen.getByText('Invalid timestamp provided');
            format.mockClear();

            rerender(<LogViewerBody entries={[newest, withoutSequence, retained]} heightClass="h-[60vh]" />);
            expect(screen.getByText('Invalid timestamp provided') === messageNode).toBe(true);
            expect(screen.queryByText('Oldest message')).toBeNull();
            expect(format).toHaveBeenCalledWith(newest.message);
            expect(format).not.toHaveBeenCalledWith(retained.message);

            act(() => fireSettingsChanged({ app: { language: 'lv' } }));
            expect((await screen.findByText('Norādīts nederīgs laika zīmogs')) === messageNode).toBe(true);
            expect(screen.getByText(withoutSequence.message)).toBeTruthy();
        } finally {
            format.mockRestore();
        }
    });

    test('applies the host height class on the shared scroll container', () => {
        const { container } = render(<LogViewerBody entries={[]} heightClass="h-[600px]" />);
        expect((container.firstChild as HTMLElement).className).toBe(
            'h-[600px] overflow-y-auto bg-base-300 text-base-content font-mono text-sm p-4 rounded-lg',
        );
    });
});
