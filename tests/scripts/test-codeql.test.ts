import { ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { main } from '../../scripts/test-codeql';
import { runTurbo } from '../../scripts/run-turbo';

jest.unmock('node:fs');
jest.unmock('fs');
jest.unmock('node:os');
jest.unmock('os');
jest.unmock('node:path');
jest.unmock('path');

jest.mock('node:child_process', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('node:child_process')>('node:child_process'),
    spawn: jest.fn(),
}));
jest.mock('../../scripts/run-turbo', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../scripts/run-turbo')>('../../scripts/run-turbo'),
    runTurbo: jest.fn(),
}));

const codeql = jest.mocked(spawn);
const unit = jest.mocked(runTurbo);
const sarif = (results: object[] = []) =>
    JSON.stringify({
        version: '2.1.0',
        runs: [{ tool: { driver: { name: 'CodeQL' } }, results }],
    });

let root: string;
let marker: string;
let log: jest.SpiedFunction<typeof console.log>;
let errors: jest.SpiedFunction<typeof console.error>;

function completedChild(status: number | null, error?: Error): ChildProcess {
    const child = new ChildProcess();
    queueMicrotask(() => {
        if (error) child.emit('error', error);
        child.emit('close', status, null);
    });
    return child;
}

function reportWith(jsReport: string, actionsReport = sarif()): void {
    codeql.mockImplementation((_command, args) => {
        const output = args?.find((arg) => arg.startsWith('--output='));
        if (output) {
            const report = output.slice('--output='.length);
            writeFileSync(report, report.endsWith('actions.sarif') ? actionsReport : jsReport);
        }
        return completedChild(0);
    });
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'gsa-test-codeql-'));
    marker = join(root, 'src', 'ts', 'package.json');
    mkdirSync(dirname(marker), { recursive: true });
    codeql.mockReset();
    unit.mockReset().mockReturnValue(0);
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    process.exitCode = undefined;
    jest.restoreAllMocks();
});

test('scans both languages with the saved config and removes the temporary databases', async () => {
    reportWith(sarif());

    await main([], root);

    expect(process.exitCode).toBe(0);
    expect(log).toHaveBeenCalledWith('CodeQL found no issues.');
    expect(unit).not.toHaveBeenCalled();
    const config = `--codescanning-config=${join(root, '.github', 'codeql', 'config.yml')}`;
    expect(codeql.mock.calls.map(([, args]) => args)).toEqual(
        ['javascript-typescript', 'actions'].flatMap((language) => [
            [
                'database',
                'create',
                expect.stringContaining(language),
                `--language=${language}`,
                '--build-mode=none',
                `--source-root=${root}`,
                config,
                '--threads=2',
            ],
            [
                'database',
                'analyze',
                expect.stringContaining(language),
                '--format=sarifv2.1.0',
                expect.stringContaining(`${language}.sarif`),
                '--threads=2',
            ],
        ]),
    );
    const database = codeql.mock.calls[0][1]?.[2] ?? '';
    expect(existsSync(dirname(database))).toBe(false);
    expect(existsSync(marker)).toBe(false);
});

test('reports findings in both languages and returns failure after Jest passes', async () => {
    const finding = { ruleId: 'js/example', message: { text: 'First line\nSecond line' } };
    const location = { artifactLocation: { uri: 'src/Space%20Name.ts' } };
    reportWith(
        sarif([
            { ...finding, locations: [{ physicalLocation: { ...location, region: { startLine: 3 } } }] },
            { ...finding, locations: [{ physicalLocation: location }] },
        ]),
        sarif([{ ...finding, ruleId: 'actions/example' }]),
    );

    await main(['--with-unit', '--selectProjects', 'node'], root);

    expect(unit).toHaveBeenCalledWith(['run', 'validate:test', '--', '--selectProjects', 'node']);
    expect(errors).toHaveBeenCalledWith('src/Space Name.ts:3:1: error: First line Second line [js/example]');
    expect(errors).toHaveBeenCalledWith('src/Space Name.ts: error: First line Second line [js/example]');
    expect(errors).toHaveBeenCalledWith('CodeQL: error: First line Second line [actions/example]');
    expect(errors).toHaveBeenCalledWith('CodeQL reported 3 finding(s).');
    expect(process.exitCode).toBe(1);
});

test('preserves the Jest exit status and skips CodeQL when Jest fails', async () => {
    jest.replaceProperty(process, 'argv', [process.execPath, 'scripts/test-codeql.ts', '--with-unit']);
    unit.mockReturnValue(7);

    await main();

    expect(unit).toHaveBeenCalledWith(['run', 'validate:test', '--']);
    expect(codeql).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(7);
});

test.each(['{invalid', JSON.stringify({ version: '2.1.0', runs: [{ results: [] }] })])(
    'rejects invalid SARIF %s',
    async (report) => {
        reportWith(report);

        await main([], root);

        expect(errors).toHaveBeenCalledWith('CodeQL returned an invalid SARIF report for javascript-typescript.');
        expect(process.exitCode).toBe(1);
    },
);

test.each([
    [
        'a missing executable',
        Object.assign(new Error('Missing executable'), { code: 'ENOENT' }),
        'Install the CodeQL CLI bundle and add codeql to PATH.',
    ],
    [
        'a permission error',
        Object.assign(new Error('Cannot start the executable'), { code: 'EACCES' }),
        'Cannot start the executable',
    ],
    ['an unexpected error', new Error('Unexpected spawn failure'), 'Unexpected spawn failure'],
    ['a failed child process', undefined, 'CodeQL database create failed for javascript-typescript.'],
])('cleans up after extraction fails with %s', async (_name, error, message) => {
    codeql.mockImplementationOnce(() => completedChild(null, error));

    await main([], root);

    expect(existsSync(marker)).toBe(false);
    expect(errors).toHaveBeenCalledWith(message);
    expect(process.exitCode).toBe(1);
});

test('an overlapping scan leaves the marker in place for the active scan', async () => {
    reportWith(sarif());
    const child = new ChildProcess();
    codeql.mockReturnValueOnce(child);

    const active = main([], root);
    try {
        await main([], root);
        expect(process.exitCode).toBe(1);
        expect(readFileSync(marker, 'utf8')).toBe('{"type":"module"}\n');
    } finally {
        child.emit('close', 0, null);
        await active;
    }

    expect(codeql).toHaveBeenCalledTimes(4);
    expect(errors).toHaveBeenCalledWith(expect.stringContaining(marker));
    expect(existsSync(marker)).toBe(false);
    expect(process.exitCode).toBe(0);
});

test.each(['SIGINT', 'SIGTERM'] as const)('handles %s and cleans up after the scanner exits', async (signal) => {
    const child = new ChildProcess();
    codeql.mockReturnValueOnce(child);
    const listeners = process.listenerCount(signal);

    const active = main([], root);
    try {
        process.emit(signal, signal);
        expect(codeql).toHaveBeenCalledWith(
            'codeql',
            expect.any(Array),
            expect.objectContaining({
                signal: expect.objectContaining({ aborted: true }),
            }),
        );
        expect(existsSync(marker)).toBe(true);
    } finally {
        child.emit('close', 0, null);
        await active;
    }

    expect(process.listenerCount(signal)).toBe(listeners);
    expect(existsSync(marker)).toBe(false);
    expect(codeql).toHaveBeenCalledTimes(1);
    expect(errors).toHaveBeenCalledWith('CodeQL scan interrupted.');
    expect(process.exitCode).toBe(1);
});

test('cleans up when interrupted between languages', async () => {
    reportWith(sarif([{ ruleId: 'js/example', message: { text: 'Example finding' } }]));
    errors.mockImplementationOnce(() => {
        process.emit('SIGTERM', 'SIGTERM');
    });

    await main([], root);

    expect(codeql).toHaveBeenCalledTimes(2);
    const database = codeql.mock.calls[0][1]?.[2] ?? '';
    expect(existsSync(dirname(database))).toBe(false);
    expect(existsSync(marker)).toBe(false);
    expect(errors).toHaveBeenCalledWith('CodeQL scan interrupted.');
    expect(process.exitCode).toBe(1);
});

test('preserves the contents of an existing package marker', async () => {
    writeFileSync(marker, '{"name":"existing"}\n');

    await main([], root);

    expect(codeql).not.toHaveBeenCalled();
    expect(readFileSync(marker, 'utf8')).toBe('{"name":"existing"}\n');
    expect(process.exitCode).toBe(1);
});

test('reports a fallback message if a failure carries no message', async () => {
    unit.mockImplementationOnce(() => {
        throw null;
    });

    await main(['--with-unit'], root);

    expect(errors).toHaveBeenCalledWith('CodeQL failed.');
    expect(process.exitCode).toBe(1);
});
