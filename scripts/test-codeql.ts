import { spawn } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { errorMessage } from '../src/ts/core/errorMessage';
import { runIfMain } from './lib/run-if-main';
import { runTurbo } from './run-turbo';

const sarifReport = z.object({
    version: z.literal('2.1.0'),
    runs: z
        .array(
            z.object({
                tool: z.object({ driver: z.object({ name: z.string().min(1) }) }),
                results: z.array(
                    z.object({
                        ruleId: z.string().min(1),
                        message: z.object({ text: z.string() }),
                        locations: z
                            .array(
                                z.object({
                                    physicalLocation: z
                                        .object({
                                            artifactLocation: z.object({ uri: z.string().transform(decodeURI) }),
                                            region: z
                                                .object({
                                                    startLine: z.int().positive(),
                                                    startColumn: z.int().positive().default(1),
                                                })
                                                .optional(),
                                        })
                                        .optional(),
                                }),
                            )
                            .optional(),
                    }),
                ),
            }),
        )
        .min(1),
});

async function runCodeQL(root: string, language: string, args: string[], signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const child = spawn('codeql', ['database', ...args, '--threads=2'], { cwd: root, stdio: 'inherit', signal });
    // Wait for close before the caller removes files used by the scanner.
    const { status, error } = await new Promise<{ status: number | null; error?: Error }>((resolve) => {
        let failure: Error | undefined;
        child.once('error', (error) => {
            failure = error;
        });
        child.once('close', (code) => resolve({ status: code, error: failure }));
    });
    signal.throwIfAborted();
    if (error) {
        if ('code' in error && error.code === 'ENOENT') {
            throw new Error('Install the CodeQL CLI bundle and add codeql to PATH.');
        }
        throw error;
    }
    if (status !== 0) throw new Error(`CodeQL database ${args[0]} failed for ${language}.`);
}

async function createDatabase(root: string, language: string, database: string, signal: AbortSignal): Promise<void> {
    const args = [
        'create',
        database,
        `--language=${language}`,
        '--build-mode=none',
        `--source-root=${root}`,
        `--codescanning-config=${join(root, '.github', 'codeql', 'config.yml')}`,
    ];
    if (language === 'actions') {
        await runCodeQL(root, language, args, signal);
        return;
    }

    // CodeQL needs the ESM source boundary to resolve imports. Use exclusive
    // creation so two scans cannot share or remove each other's marker.
    const marker = join(root, 'src', 'ts', 'package.json');
    const file = openSync(marker, 'wx');
    try {
        try {
            writeFileSync(file, '{"type":"module"}\n');
        } finally {
            closeSync(file);
        }
        await runCodeQL(root, language, args, signal);
    } finally {
        unlinkSync(marker);
    }
}

function readFindings(report: string, language: string) {
    try {
        const data: unknown = JSON.parse(readFileSync(report, 'utf8'));
        return sarifReport.parse(data).runs.flatMap(({ results }) => results);
    } catch {
        throw new Error(`CodeQL returned an invalid SARIF report for ${language}.`);
    }
}

async function scan(root: string, signal: AbortSignal): Promise<number> {
    const work = mkdtempSync(join(tmpdir(), 'gsa-codeql-'));
    let findings = 0;
    try {
        for (const language of ['javascript-typescript', 'actions']) {
            const database = join(work, language);
            const report = `${database}.sarif`;
            await createDatabase(root, language, database, signal);
            // Use the suite and exclusions saved by database create.
            await runCodeQL(
                root,
                language,
                ['analyze', database, '--format=sarifv2.1.0', `--output=${report}`],
                signal,
            );
            for (const result of readFindings(report, language)) {
                const physical = result.locations?.[0]?.physicalLocation;
                const path = physical?.artifactLocation.uri ?? 'CodeQL';
                const region = physical?.region;
                const location = region ? `${path}:${region.startLine}:${region.startColumn}` : path;
                console.error(
                    `${location}: error: ${result.message.text.replace(/\s*\r?\n\s*/gu, ' ')} [${result.ruleId}]`,
                );
                findings++;
            }
        }
        signal.throwIfAborted();
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
    if (findings > 0) {
        console.error(`CodeQL reported ${findings} finding(s).`);
        return 1;
    }
    console.log('CodeQL found no issues.');
    return 0;
}

async function main(args = process.argv.slice(2), root = join(__dirname, '..')): Promise<void> {
    try {
        if (args[0] === '--with-unit') {
            const status = runTurbo(['run', 'validate:test', '--', ...args.slice(1)]);
            if (status !== 0) {
                process.exitCode = status;
                return;
            }
        }
        const cancellation = new AbortController();
        const interrupt = () => cancellation.abort(new Error('CodeQL scan interrupted.'));
        process.on('SIGINT', interrupt);
        process.on('SIGTERM', interrupt);
        try {
            process.exitCode = await scan(root, cancellation.signal);
        } finally {
            process.off('SIGINT', interrupt);
            process.off('SIGTERM', interrupt);
        }
    } catch (error) {
        console.error(errorMessage(error) ?? 'CodeQL failed.');
        process.exitCode = 1;
    }
}

runIfMain(require.main, module, main);

export { main };
