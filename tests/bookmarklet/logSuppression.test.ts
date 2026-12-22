import { platform } from '../../src/ts/core/platform/port';
import { endOperation, getRecentLogs, startOperation, writeLog } from '../../src/ts/core/logger/write';

test('suppressed logs do not reach buffers, operations, console or the GUI', () => {
    const capabilities = platform().capabilities;
    const original = capabilities.suppressLogs;
    const sink = jest.fn();
    const globals = globalThis as typeof globalThis & { sendLogToGUI?: typeof sink };
    const previousSink = globals.sendLogToGUI;
    globals.sendLogToGUI = sink;
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const count = getRecentLogs().length;
    try {
        capabilities.suppressLogs = true;
        writeLog('INFO', 'private fixture', { id: 'private fixture' });
        startOperation('private fixture', 'private fixture');
        expect(endOperation('private fixture')).toBeUndefined();
        capabilities.suppressLogs = false;
        expect(endOperation('private fixture')).toBeUndefined();
        expect(getRecentLogs()).toHaveLength(count);
        expect(sink).not.toHaveBeenCalled();
        expect(consoleSpy).not.toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalled();
        writeLog('INFO', 'public fixture');
        expect(getRecentLogs()).toHaveLength(count + 1);
        expect(sink).toHaveBeenCalledTimes(1);
    } finally {
        if (original === undefined) delete capabilities.suppressLogs;
        else capabilities.suppressLogs = original;
        if (previousSink === undefined) delete globals.sendLogToGUI;
        else globals.sendLogToGUI = previousSink;
        consoleSpy.mockRestore();
        errorSpy.mockRestore();
    }
});
