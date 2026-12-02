/**
 * CLI scenario commands over the scenario IPC handlers (mocked): output,
 * the import preview + --yes gate, file reads/writes and exit codes.
 */

jest.mock('../../src/ts/core/logger', () => {
    const calls: { level: string; msg: string }[] = [];
    const rec = (level: string) => (msg: unknown) => calls.push({ level, msg: String(msg) });
    const cat = { info: rec('info'), error: rec('error'), success: rec('success'), warning: rec('warning') };
    return {
        __calls: calls,
        withCategory: jest.fn(() => cat),
        printLine: rec('stdout'),
        printDocument: rec('stdout'),
        printStderr: rec('stderr'),
    };
});
jest.mock('../../src/ts/core/ipc/scenarios.handlers', () => {
    const handlers = Object.fromEntries(
        [
            'get-scenarios',
            'preview-scenario-import',
            'import-scenario',
            'export-scenario',
            'rename-scenario',
            'delete-scenario',
            'get-scenario-status',
            'reset-scenario-state',
            'reset-all-scenario-state',
            'dry-run-scenario',
            'simulate-scenario',
            'get-installation-scenario',
            'set-installation-scenario',
            'transfer-installation-scenario-owner',
            'pause-scenario',
            'resume-scenario',
            'handoff-scenario',
            'clear-scenario-assignment',
            'get-photo-pools',
            'set-photo-pool',
            'create-photo-pool',
            'delete-photo-pool',
            'rename-photo-pool',
            'get-scenario-snapshot',
            'get-stop-status',
        ].map((channel) => [channel, jest.fn()]),
    );
    return { __handlers: handlers, buildHandlers: () => handlers };
});
jest.mock('node:fs', () => ({
    readFileSync: jest.fn(),
    writeFileSync: jest.fn(),
    openSync: jest.fn(),
    readSync: jest.fn(),
    closeSync: jest.fn(),
}));

import { SCENARIO_CAPS } from '../../src/ts/core/scenarios/vocabulary';
import { invalid } from '../helpers/invalid';
import fsModule = require('node:fs');
const fs = jest.mocked(fsModule);
import loggerModule = require('../../src/ts/core/logger');
const logger = jest.mocked(invalid<typeof loggerModule & { __calls: { level: string; msg: string }[] }>(loggerModule));
type Handlers = ReturnType<typeof scenarios_handlersModule.buildHandlers>;
type Resolved<K extends keyof Handlers> = Awaited<ReturnType<Handlers[K]>>;
const { __handlers: h } = jest.mocked(
    invalid<typeof scenarios_handlersModule & { __handlers: Handlers }>(
        require('../../src/ts/core/ipc/scenarios.handlers'),
    ),
);
import cmd = require('../../src/ts/shells/cli/commands/scenarios');
import type * as scenarios_handlersModule from '../../src/ts/core/ipc/scenarios.handlers';
import type { ScenarioIssue } from '../../src/ts/core/settings/scenarioSchema';

const lines = (level?: string) => logger.__calls.filter((c) => !level || c.level === level).map((c) => c.msg);
const text = (level?: string) => lines(level).join('\n');

beforeEach(() => {
    logger.__calls.length = 0;
    jest.clearAllMocks();
});

const failure: { success: false; error: string; issues: ScenarioIssue[] } = {
    success: false,
    error: 'bad',
    issues: [
        { path: 'start', message: 'No phase' },
        { path: '', message: 'Root' },
    ],
};

describe('list-scenarios', () => {
    test('lists scenarios with their phases and the templates', async () => {
        h['get-scenarios'].mockResolvedValue(
            invalid({
                success: true,
                scenarios: {
                    Plan: { start: 'main', description: 'Mine', phases: { main: {}, done: {} } },
                    Bare: { start: 'a', phases: { a: {} } },
                },
            }),
        );
        await expect(cmd.listScenarios()).resolves.toBe(0);
        expect(text()).toContain('Plan — 2 phase(s), starts in "main"');
        expect(text()).toContain('Mine');
        expect(text()).toContain('Templates: exhibitionDoubleDip');
    });

    test('a stored name, description or start phase cannot drive the terminal or reorder what is shown', async () => {
        const bidi = '\u202E';
        const esc = String.fromCharCode(27);
        h['get-scenarios'].mockResolvedValue(
            invalid({
                success: true,
                scenarios: {
                    [`Evil${bidi}name${esc}[31m`]: {
                        start: `ma${bidi}in`,
                        description: `desc${bidi}${esc}[2Jtext`,
                        phases: { [`ma${bidi}in`]: {} },
                    },
                },
            }),
        );
        await expect(cmd.listScenarios()).resolves.toBe(0);
        expect(text()).toContain('Evilname — 1 phase(s), starts in "main"');
        expect(text()).toContain('desctext');
        expect(text()).not.toMatch(/(?!\n)[\p{Cc}\p{Cf}]/u);
    });

    test('an empty list and a failure', async () => {
        h['get-scenarios'].mockResolvedValueOnce(invalid({ success: true, scenarios: {} }));
        await cmd.listScenarios();
        expect(text()).toContain('No scenarios yet.');
        h['get-scenarios'].mockResolvedValueOnce(invalid(failure));
        await expect(cmd.listScenarios()).resolves.toBe(1);
        expect(text('error')).toContain('start: No phase');
        expect(text('error')).toContain('(document): Root');
    });
});

describe('scenario-template', () => {
    test('prints or writes a template; an unknown id fails', async () => {
        await expect(cmd.scenarioTemplate('eveningBoost')).resolves.toBe(0);
        // The document goes to the console with its line breaks, never into the log as one line.
        expect(text('info')).toBe('');
        expect(text('stdout')).toContain('{\n  "name": "Evening boost before the last day"');
        expect(text('stdout').endsWith('}')).toBe(true);
        await expect(cmd.scenarioTemplate('eveningBoost', 'out.json')).resolves.toBe(0);
        expect(fs.writeFileSync).toHaveBeenCalledWith('out.json', expect.stringContaining('Evening boost'), 'utf8');
        await expect(cmd.scenarioTemplate('nope')).resolves.toBe(1);
    });

    test('a write error fails', async () => {
        fs.writeFileSync.mockImplementationOnce(() => {
            throw new Error('EACCES');
        });
        await expect(cmd.scenarioTemplate('eveningBoost', '/root/x.json')).resolves.toBe(1);
        expect(text('error')).toContain('Could not write /root/x.json: EACCES');
    });
});

describe('import-scenario', () => {
    const preview = (overrides = {}) =>
        invalid<Resolved<'preview-scenario-import'>>({
            success: true,
            exists: false,
            preview: {
                name: 'Plan',
                start: 'main',
                description: 'Mine',
                phases: [
                    { name: 'main', rules: 2, settings: ['exposure', 'exposureTarget'] },
                    { name: 'done', rules: 0, settings: [] },
                ],
                spending: [{ action: 'swap', phase: 'main', rule: 'Hold it' }],
                flagged: [],
                limits: { swaps: 3 },
                ...overrides,
            },
        });

    beforeEach(() => fs.readFileSync.mockReturnValue('{"name":"Plan"}'));

    test('without --yes it only shows what the scenario does', async () => {
        h['preview-scenario-import'].mockResolvedValue(preview());
        await expect(cmd.importScenarioCmd('plan.json')).resolves.toBe(0);
        expect(text()).toContain('phase main: 2 rule(s), settings: exposure, exposureTarget');
        expect(text()).toContain('swap (main → Hold it)');
        expect(text()).toContain('Limits: 3 swaps');
        expect(text()).toContain('re-run: import-scenario plan.json --yes');
        expect(h['import-scenario']).not.toHaveBeenCalled();
    });

    test('the preview of an imported file cannot drive the terminal or reorder what is shown', async () => {
        const bidi = '\u202E';
        const esc = String.fromCharCode(27);
        const hostile = preview({
            name: `Pl${bidi}an${esc}[31m`,
            start: `ma${bidi}in`,
            description: `de${bidi}sc${esc}[2J`,
            phases: [{ name: `ma${bidi}in`, rules: 1, settings: [] }],
            spending: [{ action: 'swap', phase: `ma${bidi}in`, rule: `Ho${bidi}ld` }],
            flagged: [{ phase: `ma${bidi}in`, key: 'chosenPhotos' }],
        });
        // `exists` too, so the overwrite warning that repeats the name is covered.
        h['preview-scenario-import'].mockResolvedValue(invalid({ ...hostile, exists: true }));
        await expect(cmd.importScenarioCmd('plan.json')).resolves.toBe(0);
        const shown = text('info') + text('warning');
        expect(shown).toContain('Scenario "Plan" — starts in phase "main"');
        expect(shown).toContain('desc');
        expect(shown).toContain('swap (main → Hold)');
        expect(shown).toContain('Phase main sets chosenPhotos');
        expect(shown).toContain('A scenario named "Plan" already exists');
        expect(shown).not.toMatch(/(?!\n)[\p{Cc}\p{Cf}]/u);
    });

    test('the preview warns about chosen photos and Only by phase', async () => {
        h['preview-scenario-import'].mockResolvedValue(
            preview({
                flagged: [
                    { phase: 'main', key: 'chosenPhotos' },
                    { phase: 'late', key: 'chosenPhotosOnly' },
                ],
            }),
        );
        await cmd.importScenarioCmd('plan.json');
        expect(text('warning')).toContain('Phase main sets chosenPhotos');
        expect(text('warning')).toContain('Phase late sets chosenPhotosOnly');
    });

    test('a scenario that spends nothing and replaces an existing one', async () => {
        h['preview-scenario-import'].mockResolvedValue(
            invalid({
                ...preview({ spending: [], limits: {}, description: '' }),
                exists: true,
            }),
        );
        await cmd.importScenarioCmd('plan.json', { overwrite: true });
        expect(text()).toContain('Spends nothing.');
        expect(text()).toContain('No spending limits.');
        expect(text('warning')).toContain('already exists');
        expect(text()).toContain('import-scenario plan.json --overwrite --yes');
    });

    test('with --yes it imports', async () => {
        h['get-scenarios'].mockResolvedValue(invalid({ success: true, scenarios: {}, revision: 4 }));
        h['preview-scenario-import'].mockResolvedValue(preview());
        h['import-scenario'].mockResolvedValue({ success: true, name: 'Plan', unboundPools: [] });
        await expect(cmd.importScenarioCmd('plan.json', { yes: true, overwrite: true })).resolves.toBe(0);
        expect(h['import-scenario']).toHaveBeenCalledWith(null, '{"name":"Plan"}', {
            overwrite: true,
            expectedDefinitionRevision: 4,
        });
        expect(text('success')).toContain('Imported scenario "Plan"');
    });

    test('an overwrite states the revision of the scenarios it read; a plain import reads nothing', async () => {
        h['preview-scenario-import'].mockResolvedValue(preview());
        h['import-scenario'].mockResolvedValue({ success: true, name: 'Plan', unboundPools: [] });
        h['get-scenarios'].mockClear();
        await cmd.importScenarioCmd('plan.json', { yes: true });
        expect(h['get-scenarios']).not.toHaveBeenCalled();
        expect(h['import-scenario']).toHaveBeenLastCalledWith(null, '{"name":"Plan"}', {
            overwrite: false,
            expectedDefinitionRevision: undefined,
        });
        // A revision that cannot be read, or a list that cannot be loaded, states none: the overwrite is a conflict.
        h['get-scenarios'].mockResolvedValueOnce(invalid({ success: true, scenarios: {}, revision: null }));
        await cmd.importScenarioCmd('plan.json', { yes: true, overwrite: true });
        expect(h['import-scenario']).toHaveBeenLastCalledWith(null, '{"name":"Plan"}', {
            overwrite: true,
            expectedDefinitionRevision: undefined,
        });
        h['get-scenarios'].mockResolvedValueOnce(invalid({ success: false, error: 'x' }));
        await cmd.importScenarioCmd('plan.json', { yes: true, overwrite: true });
        expect(h['import-scenario']).toHaveBeenLastCalledWith(null, '{"name":"Plan"}', {
            overwrite: true,
            expectedDefinitionRevision: undefined,
        });
    });

    test('an unreadable file, an invalid scenario and a failed import', async () => {
        fs.readFileSync.mockImplementationOnce(() => {
            throw new Error('ENOENT');
        });
        await expect(cmd.importScenarioCmd('missing.json')).resolves.toBe(1);
        h['preview-scenario-import'].mockResolvedValueOnce(failure);
        await expect(cmd.importScenarioCmd('plan.json')).resolves.toBe(1);
        expect(text('error')).toContain('plan.json is not a valid scenario: bad');
        h['preview-scenario-import'].mockResolvedValueOnce(preview());
        h['import-scenario'].mockResolvedValueOnce(failure);
        await expect(cmd.importScenarioCmd('plan.json', { yes: true })).resolves.toBe(1);
    });
});

describe('export / rename / delete', () => {
    test('success paths', async () => {
        h['export-scenario'].mockResolvedValue({ success: true, json: '{}\n', omitted: [] });
        await expect(cmd.exportScenarioCmd('Plan', 'plan.json')).resolves.toBe(0);
        expect(fs.writeFileSync).toHaveBeenCalledWith('plan.json', '{}\n', 'utf8');
        h['rename-scenario'].mockResolvedValue({ success: true, name: 'New' });
        await expect(cmd.renameScenarioCmd('Old', 'New')).resolves.toBe(0);
        h['delete-scenario'].mockResolvedValue({ success: true });
        await expect(cmd.deleteScenarioCmd('Plan')).resolves.toBe(0);
        expect(text('success')).toContain('Deleted "Plan"');
    });

    test('exported JSON on stdout parses even with a credential-looking description, and the note stays out of it', async () => {
        const doc = JSON.stringify({ name: 'Plan', description: 'token: x password=y' }, null, 2);
        h['export-scenario'].mockResolvedValue({ success: true, json: `${doc}\n`, omitted: ['chosenPhotos'] });
        await expect(cmd.exportScenarioCmd('Plan')).resolves.toBe(0);
        // stdout holds the document and nothing else: it round-trips (redaction would corrupt it).
        expect(JSON.parse(text('stdout'))).toEqual({ name: 'Plan', description: 'token: x password=y' });
        // The note about the omitted list went to stderr, not into the piped document or the log.
        expect(text('stderr')).toBe('Left out of the export (they belong to your account): chosenPhotos');
        expect(text('stdout')).not.toContain('Left out');
        expect(text('warning')).toBe('');
    });

    test('the document keeps its meaning on stdout and in --file: unsafe characters are escaped, not removed, identically', async () => {
        const name = `a${String.fromCharCode(27)}b\u2028c\u202Ed\u0085e\u200Df`;
        const doc = `${JSON.stringify({ name, description: 'tag: \u{E0041}' }, null, 2)}\n`;
        // JSON.stringify leaves U+2028, U+202E, U+0085 and the tag character raw.
        expect(doc).toMatch(/[\u2028\u202E\u0085]/);
        h['export-scenario'].mockResolvedValue({ success: true, json: doc, omitted: [] });

        await expect(cmd.exportScenarioCmd('Plan')).resolves.toBe(0);
        await expect(cmd.exportScenarioCmd('Plan', 'plan.json')).resolves.toBe(0);

        const written = String(fs.writeFileSync.mock.calls[0][1]);
        expect(`${text('stdout')}\n`).toBe(written);
        expect(written).not.toMatch(/(?![\n\u200D])[\p{Cc}\p{Cf}\u2028\u2029]/u);
        expect(written).toContain('\\u2028');
        expect(written).toContain('\\udb40\\udc41');
        // The joiner stays, and the document parses back to the original values.
        expect(written).toContain('\u200D');
        expect(JSON.parse(written)).toEqual(JSON.parse(doc));
    });

    test('an export says which account-bound settings it left out', async () => {
        h['export-scenario'].mockResolvedValue({ success: true, json: '{}\n', omitted: ['chosenPhotos'] });
        await expect(cmd.exportScenarioCmd('Plan', 'plan.json')).resolves.toBe(0);
        expect(text('warning')).toContain('Left out of the export (they belong to your account): chosenPhotos');
        expect(fs.writeFileSync).toHaveBeenCalledWith('plan.json', '{}\n', 'utf8');
    });

    test('failures exit 1', async () => {
        for (const [channel, run] of [
            ['export-scenario', () => cmd.exportScenarioCmd('Plan')],
            ['rename-scenario', () => cmd.renameScenarioCmd('Old', 'New')],
            ['delete-scenario', () => cmd.deleteScenarioCmd('Plan')],
        ] as const) {
            h[channel].mockResolvedValueOnce({ success: false, error: 'not-found' });
            await expect(run()).resolves.toBe(1);
        }
    });
});

describe('scenario-status', () => {
    const status = (overrides?: Record<string, unknown>) =>
        invalid<Resolved<'get-scenario-status'>>({
            success: true,
            assigned: 'Plan',
            scenario: { name: 'Plan', start: 'main' },
            corrupt: false,
            state: null,
            ...overrides,
        });

    test('no scenario, an unknown one, unreadable state, not started', async () => {
        h['get-scenario-status'].mockResolvedValueOnce(status({ assigned: '' }));
        await expect(cmd.scenarioStatusCmd('7')).resolves.toBe(0);
        expect(text()).toContain('has no scenario');
        h['get-scenario-status'].mockResolvedValueOnce(status({ assigned: 'Gone', scenario: null }));
        await cmd.scenarioStatusCmd('7');
        expect(text('warning')).toContain('"Gone", which does not exist');
        h['get-scenario-status'].mockResolvedValueOnce(status({ corrupt: 'file' }));
        await expect(cmd.scenarioStatusCmd('7')).resolves.toBe(1);
        expect(text('error')).toContain('scenario-reset --all');
        h['get-scenario-status'].mockResolvedValueOnce(status({ corrupt: 'record' }));
        await expect(cmd.scenarioStatusCmd('7')).resolves.toBe(1);
        expect(text('error')).toContain('This challenge’s saved scenario progress is unreadable');
        expect(text('error')).toContain('scenario-reset --challenge=7');
        h['get-scenario-status'].mockResolvedValueOnce(status({ corrupt: 'unloaded' }));
        await expect(cmd.scenarioStatusCmd('7')).resolves.toBe(1);
        expect(text('error')).toContain('could not be loaded yet; the app retries — reopen the app if it persists');
        h['get-scenario-status'].mockResolvedValueOnce(status());
        await cmd.scenarioStatusCmd('7');
        expect(text()).toContain('Not started yet');
        h['get-scenario-status'].mockResolvedValueOnce({ success: false, error: 'invalid-args' });
        await expect(cmd.scenarioStatusCmd('')).resolves.toBe(1);
    });

    test('a running plan: phase, memory, spends, interruption, last action and problem', async () => {
        h['get-scenario-status'].mockResolvedValue(
            status({
                state: {
                    phase: 'holding',
                    phaseEnteredAt: 1_800_000_000,
                    memory: { held: 'p1' },
                    spent: { swaps: 1 },
                    inFlight: { ruleId: 'r1', actionIndex: 1 },
                    lastAction: { action: 'swap', ruleId: 'r1', at: 1_800_000_100 },
                    lastError: { message: 'boost not avail\u202Eable', at: 1_800_000_200 },
                },
            }),
        );
        await cmd.scenarioStatusCmd('7');
        expect(text()).toContain('Phase: holding');
        expect(text()).toContain('Remembered: held=p1');
        expect(text()).toContain('Spent: 1 swaps, 0 keys, 0 fills');
        expect(text()).toContain('resumes at action 2');
        expect(text()).toContain('Last action: swap (r1)');
        // The stored message is stripped of bidi controls before it is printed.
        expect(text('warning')).toContain('Last problem: boost not available');
        expect(text('warning')).not.toContain('\u202E');
    });

    test('Manual Only says a started plan is paused', async () => {
        const started = {
            phase: 'main',
            phaseEnteredAt: 1,
            memory: {},
            spent: {},
            inFlight: null,
            lastAction: null,
            lastError: null,
        };
        h['get-scenario-status'].mockResolvedValueOnce(status({ manualOnly: true, state: started }));
        await expect(cmd.scenarioStatusCmd('7')).resolves.toBe(0);
        expect(text()).toContain('Paused (Manual Only): no step runs and no check is due.');
        logger.__calls.length = 0;
        h['get-scenario-status'].mockResolvedValueOnce(status({ manualOnly: false }));
        await cmd.scenarioStatusCmd('7');
        expect(text()).not.toContain('Paused (Manual Only)');
    });

    test('a paused plan that has not started does not promise the next voting pass', async () => {
        h['get-scenario-status'].mockResolvedValueOnce(status({ manualOnly: true }));
        await cmd.scenarioStatusCmd('7');
        expect(text()).toContain('Not started yet — it starts in phase "main" once Manual Only is off.');
        // The card says no more for a plan that has not started, and neither does the CLI.
        expect(text()).not.toContain('Paused (Manual Only)');
        expect(text()).not.toContain('next voting pass');
    });

    test('a quiet plan prints only its phase', async () => {
        h['get-scenario-status'].mockResolvedValue(
            status({
                state: {
                    phase: 'main',
                    phaseEnteredAt: 1,
                    memory: {},
                    spent: {},
                    inFlight: null,
                    lastAction: null,
                    lastError: null,
                },
            }),
        );
        await cmd.scenarioStatusCmd('7');
        expect(text()).not.toContain('Remembered');
    });
});

describe('scenario-reset / dry-run / vocabulary', () => {
    test('reset', async () => {
        h['reset-scenario-state'].mockResolvedValueOnce({ success: true }).mockResolvedValueOnce(invalid(failure));
        await expect(cmd.scenarioResetCmd('7')).resolves.toBe(0);
        await expect(cmd.scenarioResetCmd('7')).resolves.toBe(1);
    });

    test('the success line says what a reset costs, for one challenge and for all of them', async () => {
        h['reset-scenario-state'].mockResolvedValueOnce({ success: true });
        await cmd.scenarioResetCmd('7');
        expect(text('success')).toContain(
            'may spend again an action whose outcome is unknown (GuruShots gave no answer, or the app could not record it)',
        );
        expect(text('success')).toContain('restarts the scenario spend counter');
        expect(text('success')).toContain('the rules that already ran can run (and spend) again');
        h['reset-all-scenario-state'].mockResolvedValueOnce({ success: true });
        await expect(cmd.scenarioResetAllCmd()).resolves.toBe(0);
        expect(text('success')).toContain('every challenge');
        expect(text('success').split('every challenge')[1]).toContain(
            'rules that already ran can run (and spend) again',
        );
    });

    test('a busy challenge or file is an error that changed nothing, never a success', async () => {
        h['reset-scenario-state'].mockResolvedValueOnce({ success: false, error: 'busy' });
        await expect(cmd.scenarioResetCmd('7')).resolves.toBe(1);
        expect(text('error')).toContain('Nothing was changed. Try again in a moment.');
        expect(text('success')).toBe('');
        h['reset-all-scenario-state'].mockResolvedValueOnce({ success: false, error: 'busy' });
        await expect(cmd.scenarioResetAllCmd()).resolves.toBe(1);
    });

    test('a lock the app cannot make is said so, with where to look, not "try again in a moment"', async () => {
        h['reset-scenario-state'].mockResolvedValueOnce({ success: false, error: 'locks-unavailable' });
        await expect(cmd.scenarioResetCmd('7')).resolves.toBe(1);
        h['reset-all-scenario-state'].mockResolvedValueOnce({ success: false, error: 'locks-unavailable' });
        await expect(cmd.scenarioResetAllCmd()).resolves.toBe(1);
        expect(lines('error')).toHaveLength(2);
        for (const line of lines('error')) {
            expect(line).toContain('cannot create its lock files in its data folder');
            expect(line).toContain('Check the folder’s permissions and the free disk space');
        }
        expect(text('error')).not.toContain('Try again in a moment');
    });

    test('a reset that could not be saved says nothing was changed and where to look, for both resets', async () => {
        h['reset-scenario-state'].mockResolvedValueOnce({ success: false, error: 'not-saved' });
        await expect(cmd.scenarioResetCmd('7')).resolves.toBe(1);
        h['reset-all-scenario-state'].mockResolvedValueOnce({ success: false, error: 'not-saved' });
        await expect(cmd.scenarioResetAllCmd()).resolves.toBe(1);
        expect(lines('error')).toHaveLength(2);
        for (const line of lines('error')) {
            expect(line).toContain('nothing was changed');
            expect(line).toContain('storage is full or not writable — logs --error has the details');
        }
    });

    test('progress that was not loaded yet is not reset, and the line says the app retries', async () => {
        h['reset-scenario-state'].mockResolvedValueOnce({ success: false, error: 'state-unloaded' });
        await expect(cmd.scenarioResetCmd('7')).resolves.toBe(1);
        h['reset-all-scenario-state'].mockResolvedValueOnce({ success: false, error: 'state-unloaded' });
        await expect(cmd.scenarioResetAllCmd()).resolves.toBe(1);
        expect(lines('error')).toHaveLength(2);
        for (const line of lines('error')) {
            expect(line).toContain('could not be loaded yet; the app retries — reopen the app if it persists');
            expect(line).toContain('Nothing is reset.');
        }
        expect(text('success')).toBe('');
    });

    test('an unreadable progress file can only be reset for every challenge, and the line says what that costs', async () => {
        h['reset-scenario-state'].mockResolvedValueOnce({ success: false, error: 'state-unreadable' });
        await expect(cmd.scenarioResetCmd('7')).resolves.toBe(1);
        expect(text('error')).toContain('scenario-reset --all');
        expect(text('error')).toContain('forgets the progress of every challenge');
        expect(text('error')).toContain(
            'may spend again an action whose outcome is unknown (GuruShots gave no answer, or the app could not record it)',
        );
    });

    test('any other failure of a reset of all is reported as it is', async () => {
        h['reset-all-scenario-state'].mockResolvedValueOnce(invalid(failure));
        await expect(cmd.scenarioResetAllCmd()).resolves.toBe(1);
        expect(text('error')).toContain('Could not reset the scenarios');
    });

    test('dry run explains every rule and what would run', async () => {
        h['dry-run-scenario'].mockResolvedValueOnce(
            invalid({
                success: true,
                scenario: 'Plan',
                phase: 'main',
                started: false,
                halted: null,
                explain: [
                    { status: 'waiting', label: 'Morning entry', reason: 'condition 1 (dailyWindow) does not hold' },
                    { status: 'waiting', label: 'Ev\u202Eil', reason: 'x' },
                ],
                fire: { ruleId: 'r2', startIndex: 1, actions: ['swap', 'boost', 'goto'] },
                nextWakeAt: 1_800_000_000,
            }),
        );
        await expect(cmd.scenarioDryRunCmd('7')).resolves.toBe(0);
        expect(text()).toContain('phase main (not started yet)');
        expect(text()).toContain('[waiting] Morning entry');
        // A rule label from the imported file is stripped of bidi controls.
        expect(text()).toContain('[waiting] Evil: x');
        expect(text()).not.toContain('\u202E');
        expect(text()).toContain('Would run now: r2 → boost, goto');
    });

    test('dry run on a Manual Only challenge says it is paused and lists no rule or check', async () => {
        h['dry-run-scenario'].mockResolvedValueOnce(
            invalid({
                success: true,
                scenario: 'Plan',
                phase: 'main',
                started: true,
                halted: null,
                manualOnly: true,
                explain: [{ status: 'ready', label: 'Rule', reason: 'all conditions hold' }],
                fire: null,
                nextWakeAt: null,
            }),
        );
        await expect(cmd.scenarioDryRunCmd('7')).resolves.toBe(0);
        expect(text()).toContain('Paused (Manual Only): nothing would run now and no check is due.');
        expect(text()).not.toContain('Next time-based check');
        expect(text()).not.toContain('[ready]');
    });

    test('dry run: nothing ready, halted, or failed', async () => {
        h['dry-run-scenario'].mockResolvedValueOnce(
            invalid({
                success: true,
                scenario: 'Plan',
                phase: 'main',
                started: true,
                halted: null,
                explain: [],
                fire: null,
                nextWakeAt: null,
            }),
        );
        await cmd.scenarioDryRunCmd('7');
        expect(text()).toContain('Nothing would run now.');
        expect(text()).toContain('nothing time-based pending');
        h['dry-run-scenario'].mockResolvedValueOnce(
            invalid({
                success: true,
                scenario: 'Plan',
                phase: 'x',
                started: true,
                halted: 'Phase gone',
            }),
        );
        await expect(cmd.scenarioDryRunCmd('7')).resolves.toBe(1);
        h['dry-run-scenario'].mockResolvedValueOnce({ success: false, error: 'no-scenario' });
        await expect(cmd.scenarioDryRunCmd('7')).resolves.toBe(1);
    });

    test('a challenge whose data cannot be read is worded, never the raw code', async () => {
        h['dry-run-scenario'].mockResolvedValueOnce({ success: false, error: 'challenge-data-incomplete' });
        await expect(cmd.scenarioDryRunCmd('7')).resolves.toBe(1);
        expect(text('error')).toContain("The challenge's data cannot be read, so the scenario cannot be checked");
        expect(text('error')).not.toContain('challenge-data-incomplete');
    });

    describe('scenario-simulate', () => {
        const UNTIL = '2026-12-01T18:00:00Z';
        const UNTIL_SEC = Date.parse(UNTIL) / 1000;
        const base = ['Plan', '--subject=active', '--challenge=7', `--until=${UNTIL}`];
        const assumptionsFd = 23;
        const assumptionsArgs = [...base, '--assumptions=a.json'];
        const assumptionsLimit = SCENARIO_CAPS.importBytes;
        const mockRead = (chunk: Buffer, offset: number) => {
            fs.readSync.mockImplementationOnce((_fd, buffer) =>
                chunk.copy(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), offset),
            );
        };
        const expectReads = (...offsets: number[]) => {
            expect(fs.readSync.mock.calls.map(([fd, , options]) => [fd, options])).toEqual(
                offsets.map((offset) => [assumptionsFd, { offset, length: assumptionsLimit + 1 - offset }]),
            );
        };
        const result = (patch: Record<string, unknown> = {}) =>
            invalid<Resolved<'simulate-scenario'>>({
                success: true,
                scenario: 'Plan',
                subject: { kind: 'active', challengeId: '7' },
                now: UNTIL_SEC - 3600,
                until: UNTIL_SEC,
                manualOnly: false,
                events: [],
                assumptions: {},
                diagnostics: [],
                deadlines: [],
                finalState: null,
                stopReason: 'idle',
                stoppedAt: UNTIL_SEC - 60,
                passes: [],
                needs: null,
                halted: null,
                ...patch,
            });

        test.each([
            [[], 'Name the scenario to simulate.'],
            [['A', 'B', '--subject=active'], 'Name one scenario only (put a name with spaces in quotes).'],
            [['Plan', '--bogus=1'], 'Unknown option --bogus.'],
            [['Plan', '--subject=active', '--subject=installation'], '--subject is given twice.'],
            [['Plan'], '--subject is missing: installation, candidate, active or completed.'],
            [
                ['Plan', '--subject=active'],
                '--until is missing: the time to simulate until, as ISO 8601 (2026-12-01T18:00:00Z).',
            ],
            [
                ['Plan', '--subject=installation', `--until=${UNTIL}`, '--challenge=7'],
                '--challenge is not used with an installation subject: the installation has no challenge.',
            ],
            [
                ['Plan', '--subject=completed', `--until=${UNTIL}`],
                '--challenge=<id> is required for a completed subject.',
            ],
            [
                ['Plan', '--subject=active', `--until=${UNTIL}`, '--challenge='],
                '--challenge=<id> is required for a active subject.',
            ],
        ])('%p fails plainly: %s', async (argv, message) => {
            await expect(cmd.scenarioSimulateCommand(argv)).resolves.toBe(1);
            expect(text('error')).toContain(message);
            expect(text('info')).toContain('Usage: scenario-simulate <name> --subject=');
            expect(h['simulate-scenario']).not.toHaveBeenCalled();
        });

        test('parseSimulateArgs: a name with = in a value keeps it, and the optional flags are carried', () => {
            expect(
                cmd.parseSimulateArgs([
                    'Plan',
                    '--subject=candidate',
                    '--challenge=9',
                    '--until=a=b',
                    '--assumptions=x=y.json',
                ]),
            ).toEqual({
                ok: true,
                name: 'Plan',
                subject: 'candidate',
                until: 'a=b',
                challenge: '9',
                assumptions: 'x=y.json',
            });
            expect(cmd.parseSimulateArgs(['Plan', '--subject=installation', '--until=2026-12-01'])).toMatchObject({
                ok: true,
                challenge: null,
                assumptions: null,
            });
        });

        test.each([
            ['2026-12-01T18:00:00Z', Date.parse('2026-12-01T18:00:00Z') / 1000],
            ['2026-12-01T18:00:00.500+02:00', Math.floor(Date.parse('2026-12-01T16:00:00.500Z') / 1000)],
            ['2026-12-01T18:00', Math.floor(Date.parse('2026-12-01T18:00') / 1000)],
            ['2026-12-01', Math.floor(Date.parse('2026-12-01') / 1000)],
            ['soon', null],
            ['2026-13-45', null],
            ['12/01/2026', null],
            ['', null],
        ])('--until %p reads as %p', (value, seconds) => {
            expect(cmd.isoToSeconds(value)).toBe(seconds);
        });

        test('sends the one request the GUI sends: an installation has no challenge', async () => {
            h['simulate-scenario'].mockResolvedValueOnce(result({ subject: { kind: 'installation' } }));
            await expect(
                cmd.scenarioSimulateCommand(['Whole', '--subject=installation', `--until=${UNTIL}`]),
            ).resolves.toBe(0);
            expect(h['simulate-scenario']).toHaveBeenCalledWith(null, {
                scenario: { name: 'Whole' },
                subject: { kind: 'installation' },
                until: UNTIL_SEC,
            });
            expect(text()).toContain('Scenario "Plan" on the installation, until');
        });

        test.each(['candidate', 'active', 'completed'])('a %s subject names its challenge', async (kind) => {
            h['simulate-scenario'].mockResolvedValueOnce(result({ subject: { kind, challengeId: '7' } }));
            await cmd.scenarioSimulateCommand(['Plan', `--subject=${kind}`, '--challenge=7', `--until=${UNTIL}`]);
            expect(h['simulate-scenario']).toHaveBeenCalledWith(null, {
                scenario: { name: 'Plan' },
                subject: { kind, challengeId: '7' },
                until: UNTIL_SEC,
            });
            expect(text()).toContain(`on ${kind} challenge 7, until`);
        });

        test.each([false, true])(
            '--assumptions checks for a byte beyond the limit (extra byte: %s)',
            async (oversized) => {
                const assumptions = { outcomes: { submit: 'success' } };
                const file = Buffer.from(JSON.stringify(assumptions).padEnd(assumptionsLimit));
                fs.openSync.mockReturnValueOnce(assumptionsFd);
                mockRead(file.subarray(0, 10), 0);
                mockRead(file.subarray(10), 10);
                mockRead(Buffer.from(oversized ? 'x' : ''), assumptionsLimit);
                if (oversized) {
                    await expect(cmd.scenarioSimulateCommand(assumptionsArgs)).resolves.toBe(1);
                    expect(text('error')).toContain('larger than 256 KB');
                    expect(h['simulate-scenario']).not.toHaveBeenCalled();
                } else {
                    h['simulate-scenario'].mockResolvedValueOnce(result({ assumptions }));
                    await expect(cmd.scenarioSimulateCommand(assumptionsArgs)).resolves.toBe(0);
                    expect(h['simulate-scenario']).toHaveBeenCalledWith(null, expect.objectContaining({ assumptions }));
                    expect(text()).toContain('Assumed: submit success. Nothing else is assumed.');
                }
                expect(fs.openSync).toHaveBeenCalledTimes(1);
                expect(fs.openSync).toHaveBeenCalledWith('a.json', 'r');
                expectReads(0, 10, assumptionsLimit);
                expect(fs.closeSync.mock.calls).toEqual([[assumptionsFd]]);
            },
        );

        test('a read error closes the assumptions file and skips simulation', async () => {
            fs.openSync.mockReturnValueOnce(assumptionsFd);
            mockRead(Buffer.from('{'), 0);
            fs.readSync.mockImplementationOnce(() => {
                throw new Error('EIO');
            });
            await expect(cmd.scenarioSimulateCommand(assumptionsArgs)).resolves.toBe(1);
            expect(text('error')).toContain('could not be read as JSON: EIO');
            expect(fs.openSync).toHaveBeenCalledTimes(1);
            expectReads(0, 1);
            expect(fs.closeSync.mock.calls).toEqual([[assumptionsFd]]);
            expect(h['simulate-scenario']).not.toHaveBeenCalled();
        });

        test.each(['ENOENT', ''])('an assumptions file open error (%p) stops before simulation', async (message) => {
            fs.openSync.mockImplementationOnce(() => {
                throw new Error(message);
            });
            await expect(cmd.scenarioSimulateCommand(assumptionsArgs)).resolves.toBe(1);
            expect(text('error')).toContain(`could not be read as JSON: ${message || 'Error'}`);
            expect(fs.readSync).not.toHaveBeenCalled();
            expect(fs.closeSync).not.toHaveBeenCalled();
            expect(h['simulate-scenario']).not.toHaveBeenCalled();
        });

        test('malformed assumptions JSON reports its parse error and skips simulation', async () => {
            fs.openSync.mockReturnValueOnce(assumptionsFd);
            mockRead(Buffer.from('{no'), 0);
            mockRead(Buffer.alloc(0), 3);
            await expect(cmd.scenarioSimulateCommand(assumptionsArgs)).resolves.toBe(1);
            expect(text('error')).toMatch(/could not be read as JSON: .+/);
            expectReads(0, 3);
            expect(fs.closeSync.mock.calls).toEqual([[assumptionsFd]]);
            expect(h['simulate-scenario']).not.toHaveBeenCalled();
        });

        test('--until that is not ISO 8601 stops before anything runs, naming it safely', async () => {
            await expect(
                cmd.scenarioSimulateCommand(['Plan', '--subject=active', '--challenge=7', '--until=to‮morrow']),
            ).resolves.toBe(1);
            expect(text('error')).toContain('--until is not a time ISO 8601 knows');
            expect(text('error')).not.toContain('‮');
            expect(h['simulate-scenario']).not.toHaveBeenCalled();
        });

        test('prints each kind of event, the deadlines, the preview, and why it stops', async () => {
            h['simulate-scenario'].mockResolvedValueOnce(
                result({
                    events: [
                        {
                            type: 'operation',
                            at: 1_800_000_000,
                            subject: '7',
                            operation: 'submitToChallenge',
                            outcome: 'success',
                            applied: true,
                        },
                        { type: 'rule', at: 1_800_000_100, subject: '7', phase: 'ma‮in', ruleId: 'r‮1', applied: true },
                        { type: 'phase', at: 1_800_000_200, subject: '7', from: 'a', to: 'b', applied: true },
                        {
                            type: 'published',
                            at: 1_800_000_300,
                            subject: '7',
                            phase: 'b',
                            validUntil: null,
                            applied: true,
                        },
                        { type: 'notice', at: 1_800_000_400, subject: '7', message: 'he‮llo', applied: true },
                        { type: 'preview', at: 1_800_009_000, subject: '7', reason: 'next-wake', applied: false },
                    ],
                    deadlines: [
                        { kind: 'submit', count: 2, at: 1_800_000_000 },
                        { kind: 'vote', start: 1_800_000_000, end: null },
                        { kind: 'publication', validUntil: null },
                    ],
                    stopReason: 'horizon',
                }),
            );
            await expect(cmd.scenarioSimulateCommand(base)).resolves.toBe(0);
            const out = text();
            expect(out).toContain('submitToChallenge 7: success');
            expect(out).toContain('[main] rule r1 ran');
            expect(out).toContain('phase a → b');
            expect(out).toContain('[b] settings published');
            expect(out).toContain('notice: hello');
            expect(out).not.toContain('‮');
            expect(out).toContain('Submit 2 by ');
            expect(out).toContain('vote window ');
            expect(out).toContain('Settings valid until nothing time-based pending');
            expect(out).toContain('Next look after that: ');
            expect(out).toContain('(not simulated)');
            expect(out).toContain('the time you asked for is reached');
            expect(out).toContain('Assumed: nothing — a step that needs an outcome stops the run.');
        });

        test('with nothing to show, it says so; paused by Manual Only, it notes it', async () => {
            h['simulate-scenario'].mockResolvedValueOnce(result({ manualOnly: true }));
            await cmd.scenarioSimulateCommand(base);
            expect(text()).toContain('Nothing would run.');
            expect(text()).toContain('Paused (Manual Only): this is what would run if the switch were off now.');
            expect(text()).toContain('waits on live data');
        });

        test('a run that needs an outcome says which, and how to assume it', async () => {
            h['simulate-scenario'].mockResolvedValueOnce(
                result({
                    stopReason: 'needsEvidence',
                    needs: { operation: 'submit', subject: '7', at: UNTIL_SEC - 100 },
                }),
            );
            await expect(cmd.scenarioSimulateCommand(base)).resolves.toBe(0);
            expect(text('warning')).toContain('Needs the outcome of "submit" for 7');
            expect(text('warning')).toContain('{ "outcomes": { "submit": "success" } }');
            expect(text()).toContain('it needs an outcome you have not assumed');
        });

        test('a halted scenario is shown with its reason', async () => {
            h['simulate-scenario'].mockResolvedValueOnce(result({ stopReason: 'halted', halted: 'Phase g‮one' }));
            await cmd.scenarioSimulateCommand(base);
            expect(text('warning')).toContain('Phase gone');
        });

        test.each([
            ['invalid-assumptions', 'The assumptions are not valid'],
            ['assumptions-too-large', 'The assumptions are too large.'],
            ['until-in-past', '--until is already past.'],
            ['simulation-busy', 'Another simulation is running'],
            ['scenario-scope-mismatch', 'This scenario does not fit that subject'],
            ['subjects-unreadable', 'could not be read, so nothing was simulated'],
            ['challenge-not-found', 'That challenge is not in the list'],
            ['unknown-scenario', 'There is no saved scenario with that name.'],
        ])('the refusal %s is worded, never the raw code', async (error, words) => {
            h['simulate-scenario'].mockResolvedValueOnce({ success: false, error });
            await expect(cmd.scenarioSimulateCommand(base)).resolves.toBe(1);
            expect(text('error')).toContain(words);
            expect(text('error')).not.toContain(error);
        });

        test('a challenge whose data cannot be read is worded, and a scenario that is not valid shows its issues', async () => {
            h['simulate-scenario'].mockResolvedValueOnce({ success: false, error: 'challenge-data-incomplete' });
            await expect(cmd.scenarioSimulateCommand(base)).resolves.toBe(1);
            expect(text('error')).toContain("The challenge's data cannot be read, so the scenario cannot be checked");
            h['simulate-scenario'].mockResolvedValueOnce({
                success: false,
                error: 'No phase',
                issues: [{ path: 'start', message: 'No phase' }],
            });
            await expect(cmd.scenarioSimulateCommand(base)).resolves.toBe(1);
            expect(text('error')).toContain('Simulation failed: No phase');
            expect(text('error')).toContain('start: No phase');
        });
    });

    test('vocabulary lists every piece', async () => {
        await expect(cmd.scenarioVocabulary()).resolves.toBe(0);
        expect(text()).toContain('dailyWindow');
        expect(text()).toContain('enterPhoto');
    });
});

describe('the installation scenario and lifecycle commands', () => {
    const wrong = (message = 'Wrong arguments') => expect(text('error')).toContain(message);

    describe('scenario-installation', () => {
        test('with no argument it shows the assignment and its owner', async () => {
            h['get-installation-scenario'].mockResolvedValue(
                invalid({
                    success: true,
                    installation: { scenario: 'Plan', executor: 'electron', generation: 4 },
                    generation: 4,
                }),
            );
            await expect(cmd.scenarioInstallationCommand([])).resolves.toBe(0);
            expect(text('info')).toContain('Installation scenario: "Plan", run by electron (generation 4).');
            h['get-installation-scenario'].mockResolvedValue(
                invalid({ success: true, installation: null, generation: 0 }),
            );
            await cmd.scenarioInstallationCommand([]);
            expect(text('info')).toContain('The installation has no scenario.');
        });

        test('a name sets it, run by the current owner, or by --executor, or by the CLI when none is set', async () => {
            h['set-installation-scenario'].mockResolvedValue(
                invalid({ success: true, installation: {}, generation: 5 }),
            );
            h['get-installation-scenario'].mockResolvedValue(
                invalid({
                    success: true,
                    installation: { scenario: 'Old', executor: 'web', generation: 4 },
                    generation: 4,
                }),
            );
            await expect(cmd.scenarioInstallationCommand(['Plan'])).resolves.toBe(0);
            expect(h['set-installation-scenario']).toHaveBeenLastCalledWith(null, 'Plan', 'web', 4);
            expect(text('success')).toContain('Installation scenario "Plan" is set, run by web.');
            await cmd.scenarioInstallationCommand(['Plan', '--executor=electron']);
            expect(h['set-installation-scenario']).toHaveBeenLastCalledWith(null, 'Plan', 'electron', 4);
            h['get-installation-scenario'].mockResolvedValue(
                invalid({ success: true, installation: null, generation: 0 }),
            );
            await cmd.scenarioInstallationCommand(['Plan']);
            expect(h['set-installation-scenario']).toHaveBeenLastCalledWith(null, 'Plan', 'cli', 0);
        });

        test('--clear clears it under its generation', async () => {
            h['get-installation-scenario'].mockResolvedValue(
                invalid({
                    success: true,
                    installation: { scenario: 'Plan', executor: 'cli', generation: 4 },
                    generation: 4,
                }),
            );
            h['clear-scenario-assignment'].mockResolvedValue(invalid({ success: true, generation: 5 }));
            await expect(cmd.scenarioInstallationCommand(['--clear'])).resolves.toBe(0);
            expect(h['clear-scenario-assignment']).toHaveBeenCalledWith(null, '@installation', 4);
            expect(text('success')).toContain('Installation scenario cleared.');
        });

        test('a refusal says why in plain words and exits 1', async () => {
            h['get-installation-scenario'].mockResolvedValue(
                invalid({ success: true, installation: null, generation: 0 }),
            );
            h['set-installation-scenario'].mockResolvedValue(invalid({ success: false, error: 'incompatible-scope' }));
            await expect(cmd.scenarioInstallationCommand(['Plan'])).resolves.toBe(1);
            expect(text('error')).toContain(
                'Could not change the installation scenario: that scenario is not an installation scenario',
            );
            h['clear-scenario-assignment'].mockResolvedValue(invalid({ success: false, error: 'weird-code' }));
            await expect(cmd.scenarioInstallationCommand(['--clear'])).resolves.toBe(1);
            expect(text('error')).toContain('weird-code');
        });

        test('progress that cannot be read stops a change, and a failed read is reported', async () => {
            h['get-installation-scenario'].mockResolvedValue(
                invalid({ success: true, installation: null, generation: null }),
            );
            await expect(cmd.scenarioInstallationCommand(['Plan'])).resolves.toBe(1);
            expect(text('error')).toContain('the saved progress cannot be read');
            expect(h['set-installation-scenario']).not.toHaveBeenCalled();
            h['get-installation-scenario'].mockResolvedValue(invalid(failure));
            await expect(cmd.scenarioInstallationCommand([])).resolves.toBe(1);
        });

        test('missing, extra and contradicting arguments fail plainly, and nothing changes', async () => {
            for (const argv of [
                ['Plan', 'Other'],
                ['--clear', 'Plan'],
                ['--clear', '--executor=cli'],
                ['--executor=cli'],
                ['Plan', '--executor=a', '--executor=b'],
                ['Plan', '--unknown'],
                ['Plan', '--clear=yes'],
            ]) {
                logger.__calls.length = 0;
                await expect(cmd.scenarioInstallationCommand(argv)).resolves.toBe(1);
                wrong();
            }
            expect(h['set-installation-scenario']).not.toHaveBeenCalled();
            expect(h['clear-scenario-assignment']).not.toHaveBeenCalled();
        });
    });

    describe('scenario-owner-transfer', () => {
        test('moves the owner under the generation given', async () => {
            h['transfer-installation-scenario-owner'].mockResolvedValue(
                invalid({ success: true, installation: { executor: 'web' }, generation: 5 }),
            );
            await expect(cmd.scenarioOwnerTransferCommand(['--executor=web', '--generation=4'])).resolves.toBe(0);
            expect(h['transfer-installation-scenario-owner']).toHaveBeenCalledWith(null, 'web', 4);
            expect(text('success')).toContain('The installation scenario is now run by web (generation 5).');
        });

        test('a refusal exits 1 and a wrong shape fails plainly', async () => {
            h['transfer-installation-scenario-owner'].mockResolvedValue(
                invalid({ success: false, error: 'stale-generation', generation: 9 }),
            );
            await expect(cmd.scenarioOwnerTransferCommand(['--executor=web', '--generation=4'])).resolves.toBe(1);
            expect(text('error')).toContain('it changed since you looked');
            for (const argv of [
                [],
                ['--executor=web'],
                ['--generation=4'],
                ['--executor=web', '--generation=x'],
                ['--executor=web', '--generation=-1'],
                ['--executor=web', '--generation=4', 'extra'],
            ]) {
                logger.__calls.length = 0;
                await expect(cmd.scenarioOwnerTransferCommand(argv)).resolves.toBe(1);
                wrong();
            }
        });
    });

    describe('scenario-pause / scenario-resume', () => {
        test('pause and resume a challenge, or the installation', async () => {
            h['pause-scenario'].mockResolvedValue(invalid({ success: true, paused: true }));
            h['resume-scenario'].mockResolvedValue(invalid({ success: true, paused: false }));
            await expect(cmd.scenarioPauseCommand(['12'])).resolves.toBe(0);
            expect(h['pause-scenario']).toHaveBeenCalledWith(null, '12');
            expect(text('success')).toContain('Paused the scenario of challenge 12.');
            await expect(cmd.scenarioResumeCommand(['installation'])).resolves.toBe(0);
            expect(h['resume-scenario']).toHaveBeenCalledWith(null, '@installation');
            expect(text('success')).toContain('Resumed the scenario of the installation.');
            await cmd.scenarioPauseCommand(['@installation']);
            expect(h['pause-scenario']).toHaveBeenLastCalledWith(null, '@installation');
        });

        test('a refusal exits 1; missing or extra arguments fail plainly', async () => {
            h['pause-scenario'].mockResolvedValue(invalid({ success: false, error: 'no-progress' }));
            await expect(cmd.scenarioPauseCommand(['12'])).resolves.toBe(1);
            expect(text('error')).toContain('Could not pause the scenario: it has no progress yet');
            h['resume-scenario'].mockResolvedValue(invalid({ success: false, error: 'busy' }));
            await expect(cmd.scenarioResumeCommand(['12'])).resolves.toBe(1);
            for (const argv of [[], ['12', '13'], ['12', '--now']]) {
                logger.__calls.length = 0;
                await expect(cmd.scenarioPauseCommand(argv)).resolves.toBe(1);
                wrong();
                logger.__calls.length = 0;
                await expect(cmd.scenarioResumeCommand(argv)).resolves.toBe(1);
                wrong();
            }
        });
    });

    describe('scenario-handoff', () => {
        test('hands a subject to a scenario, or clears it, under the generation given', async () => {
            h['handoff-scenario'].mockResolvedValue(invalid({ success: true, generation: 3 }));
            h['clear-scenario-assignment'].mockResolvedValue(invalid({ success: true, generation: 4 }));
            await expect(cmd.scenarioHandoffCommand(['12', 'Next', '--generation=2'])).resolves.toBe(0);
            expect(h['handoff-scenario']).toHaveBeenCalledWith(null, '12', 'Next', 2);
            expect(text('success')).toContain('Challenge 12 now follows "Next".');
            await expect(cmd.scenarioHandoffCommand(['12', '--clear', '--generation=3'])).resolves.toBe(0);
            expect(h['clear-scenario-assignment']).toHaveBeenCalledWith(null, '12', 3);
            expect(text('success')).toContain('Challenge 12 has no scenario now.');
            await cmd.scenarioHandoffCommand(['installation', 'Next', '--generation=2']);
            expect(h['handoff-scenario']).toHaveBeenLastCalledWith(null, '@installation', 'Next', 2);
            expect(text('success')).toContain('The installation now follows "Next".');
            await cmd.scenarioHandoffCommand(['installation', '--clear', '--generation=2']);
            expect(text('success')).toContain('The installation has no scenario now.');
        });

        test('a refusal exits 1', async () => {
            h['handoff-scenario'].mockResolvedValue(invalid({ success: false, error: 'unresolved-spend' }));
            await expect(cmd.scenarioHandoffCommand(['12', 'Next', '--generation=2'])).resolves.toBe(1);
            expect(text('error')).toContain('Could not hand over the scenario: a spend may not be finished');
            h['clear-scenario-assignment'].mockResolvedValue(invalid({ success: false, error: 'busy' }));
            await expect(cmd.scenarioHandoffCommand(['12', '--clear', '--generation=2'])).resolves.toBe(1);
        });

        test('missing, extra and contradicting arguments fail plainly', async () => {
            for (const argv of [
                [],
                ['12'],
                ['12', 'Next'],
                ['12', '--clear'],
                ['12', 'Next', '--clear', '--generation=2'],
                ['12', 'Next', 'More', '--generation=2'],
                ['12', 'Next', '--generation=2', '--generation=3'],
                ['12', 'Next', '--generation=two'],
                ['12', 'Next', '--generation=2', '--other'],
            ]) {
                logger.__calls.length = 0;
                await expect(cmd.scenarioHandoffCommand(argv)).resolves.toBe(1);
                wrong();
            }
            expect(h['handoff-scenario']).not.toHaveBeenCalled();
        });
    });

    describe('photo-pool', () => {
        test('list names each pool and how many photos it holds', async () => {
            h['get-photo-pools'].mockResolvedValue(invalid({ success: true, pools: { a: ['1', '2'], b: [] } }));
            await expect(cmd.photoPoolCommand(['list'])).resolves.toBe(0);
            expect(text('info')).toContain('Photo pools (2):');
            expect(text('info')).toContain('a — 2 photo(s)');
            h['get-photo-pools'].mockResolvedValue(invalid({ success: true, pools: {} }));
            await cmd.photoPoolCommand(['list']);
            expect(text('info')).toContain('No photo pools yet.');
            h['get-photo-pools'].mockResolvedValue(invalid(failure));
            await expect(cmd.photoPoolCommand(['list'])).resolves.toBe(1);
        });

        test('save, delete and rename call the handlers and report plainly', async () => {
            h['set-photo-pool'].mockResolvedValue(invalid({ success: true }));
            h['delete-photo-pool'].mockResolvedValue(invalid({ success: true }));
            h['rename-photo-pool'].mockResolvedValue(invalid({ success: true }));
            await expect(cmd.photoPoolCommand(['save', 'a', '1', '2'])).resolves.toBe(0);
            expect(h['set-photo-pool']).toHaveBeenCalledWith(null, 'a', ['1', '2']);
            expect(text('success')).toContain('Saved the pool "a" (2 photo(s)).');
            await expect(cmd.photoPoolCommand(['delete', 'a'])).resolves.toBe(0);
            expect(h['delete-photo-pool']).toHaveBeenCalledWith(null, 'a');
            expect(text('success')).toContain('Deleted the pool "a".');
            await expect(cmd.photoPoolCommand(['rename', 'a', 'b'])).resolves.toBe(0);
            expect(h['rename-photo-pool']).toHaveBeenCalledWith(null, 'a', 'b');
            expect(text('success')).toContain('Renamed the pool "a" to "b".');
        });

        test('create makes a pool that does not exist yet, and a name that is taken exits 1 with its reason', async () => {
            h['create-photo-pool'].mockResolvedValue(invalid({ success: true }));
            await expect(cmd.photoPoolCommand(['create', 'a', '1', '2'])).resolves.toBe(0);
            expect(h['create-photo-pool']).toHaveBeenCalledWith(null, 'a', ['1', '2']);
            expect(text('success')).toContain('Created the pool "a" (2 photo(s)).');
            // Create never replaces: it does not go through the upsert.
            expect(h['set-photo-pool']).not.toHaveBeenCalled();
            h['create-photo-pool'].mockResolvedValue(invalid({ success: false, error: 'exists' }));
            await expect(cmd.photoPoolCommand(['create', 'a', '1'])).resolves.toBe(1);
            expect(text('error')).toContain('Could not create the pool: a pool with that name exists');
        });

        test('a refusal exits 1 with its reason', async () => {
            h['set-photo-pool'].mockResolvedValue(invalid({ success: false, error: 'cap' }));
            await expect(cmd.photoPoolCommand(['save', 'a', '1'])).resolves.toBe(1);
            expect(text('error')).toContain('Could not save the pool: the account is at its pool limit');
            h['delete-photo-pool'].mockResolvedValue(invalid({ success: false, error: 'unresolved-work' }));
            await expect(cmd.photoPoolCommand(['delete', 'a'])).resolves.toBe(1);
            h['rename-photo-pool'].mockResolvedValue(invalid({ success: false, error: 'exists' }));
            await expect(cmd.photoPoolCommand(['rename', 'a', 'b'])).resolves.toBe(1);
            expect(text('error')).toContain('a pool with that name exists');
        });

        test('an unknown action, and missing or extra arguments, fail plainly', async () => {
            for (const argv of [
                [],
                ['other'],
                ['list', 'x'],
                ['save'],
                ['save', 'a'],
                ['create'],
                ['create', 'a'],
                ['delete'],
                ['delete', 'a', 'b'],
                ['rename', 'a'],
                ['rename', 'a', 'b', 'c'],
                ['list', '--x'],
            ]) {
                logger.__calls.length = 0;
                await expect(cmd.photoPoolCommand(argv)).resolves.toBe(1);
                wrong();
            }
            expect(h['set-photo-pool']).not.toHaveBeenCalled();
        });
    });

    describe('scenario-snapshot', () => {
        const base = (over: object = {}) => ({
            success: true,
            subject: '12',
            assignment: 'Plan',
            corrupt: false,
            paused: null,
            generation: 3,
            withdrawn: false,
            base: {
                a: { state: 'known', value: { kind: 'number', value: 1, quantity: 'count' } },
                b: { state: 'known', value: { kind: 'number', value: 2, quantity: 'count' } },
                c: { state: 'unknown', reason: 'x', dependencies: [] },
            },
            effective: {
                a: { state: 'known', value: { kind: 'number', value: 1, quantity: 'count' } },
                b: { state: 'known', value: { kind: 'number', value: 5, quantity: 'count' } },
                c: { state: 'unknown', reason: 'no-publication', dependencies: [] },
                d: { state: 'absent', reason: 'not-present' },
            },
            overlay: null,
            publication: { revision: 2, observedAt: 100, validUntil: null, profile: null },
            schedules: null,
            pins: { effective: { boost: '9', turbo: null }, stored: { boost: null, turbo: null } },
            pool: { name: 'p', only: true, inOrder: false, ids: ['1', '2'], block: null },
            ...over,
        });

        test('a challenge: its scenario, generation, what differs from the saved settings, what is unavailable, its pins and pool', async () => {
            h['get-scenario-snapshot'].mockResolvedValue(invalid(base()));
            await expect(cmd.scenarioSnapshotCommand(['12'])).resolves.toBe(0);
            expect(h['get-scenario-snapshot']).toHaveBeenCalledWith(null, '12');
            const out = text('info');
            expect(out).toContain('Challenge 12: scenario "Plan", generation 3.');
            expect(out).toContain('Not paused.');
            expect(out).toContain('b: 2 → 5');
            expect(out).toContain('c: not available (no-publication)');
            expect(out).toContain('d: not available (not-present)');
            expect(out).toContain('Boost pin: 9');
            expect(out).toContain('Turbo pin: none');
            expect(out).toContain('Photo pool "p": 2 photo(s)');
            expect(out).toContain('Settings published (revision 2).');
        });

        test('a list value, an unreadable saved value, a missing one, a pause with no reason and a Boost pin of none', async () => {
            h['get-scenario-snapshot'].mockResolvedValue(
                invalid(
                    base({
                        paused: { at: 100, reason: '' },
                        base: { l: { state: 'unknown', reason: 'x', dependencies: [] } },
                        effective: {
                            l: { state: 'known', value: { kind: 'list', value: ['a', 'b'] } },
                            m: { state: 'known', value: { kind: 'string', value: 'v' } },
                        },
                        pins: { effective: { boost: null, turbo: '4' }, stored: { boost: null, turbo: null } },
                    }),
                ),
            );
            await cmd.scenarioSnapshotCommand(['12']);
            const out = text('info');
            expect(out).toContain('l: (unknown) → a, b');
            expect(out).toContain('m: (absent) → v');
            expect(out).toMatch(/^Paused since .+\.$/m);
            expect(out).toContain('Boost pin: none');
            expect(out).toContain('Turbo pin: 4');
        });

        test('the installation, paused and withdrawn, with an unreadable progress record', async () => {
            h['get-scenario-snapshot'].mockResolvedValue(
                invalid(
                    base({
                        subject: '@installation',
                        assignment: { scenario: 'Plan', executor: 'cli', generation: 4 },
                        paused: { at: 100, reason: 'later' },
                        withdrawn: true,
                        pins: null,
                        pool: null,
                        publication: null,
                    }),
                ),
            );
            await expect(cmd.scenarioSnapshotCommand(['installation'])).resolves.toBe(0);
            expect(h['get-scenario-snapshot']).toHaveBeenCalledWith(null, '@installation');
            const out = text('info');
            expect(out).toContain('The installation: scenario "Plan", run by cli, generation 3.');
            expect(out).toContain('Paused');
            expect(out).toContain('later');
            expect(out).toContain('A full Stop withdrew its settings');
            h['get-scenario-snapshot'].mockResolvedValue(
                invalid(base({ corrupt: 'record', generation: null, assignment: null, pool: null, pins: null })),
            );
            logger.__calls.length = 0;
            await cmd.scenarioSnapshotCommand(['12']);
            expect(text('info')).toContain('Challenge 12: no scenario, generation unknown.');
            expect(text('warning')).toContain('The saved progress cannot be read.');
        });

        test('a failure exits 1, and the arguments are checked', async () => {
            h['get-scenario-snapshot'].mockResolvedValue(invalid(failure));
            await expect(cmd.scenarioSnapshotCommand(['12'])).resolves.toBe(1);
            for (const argv of [[], ['12', '13'], ['12', '--x']]) {
                logger.__calls.length = 0;
                await expect(cmd.scenarioSnapshotCommand(argv)).resolves.toBe(1);
                wrong();
            }
        });
    });

    describe('stop-status', () => {
        test('says whether the fence is blocked, whether the last Stop is durable and whether the owner acknowledged it', async () => {
            h['get-stop-status'].mockResolvedValue(
                invalid({
                    success: true,
                    fence: {
                        state: 'ok',
                        stopEpoch: 2,
                        blocked: true,
                        lastStop: { requestId: 'r', at: 100, durable: true },
                        lastArm: null,
                    },
                    durable: true,
                    ownerAcknowledged: true,
                }),
            );
            await expect(cmd.stopStatusCommand([])).resolves.toBe(0);
            const out = text('info');
            expect(out).toContain('Stop fence: epoch 2, blocked.');
            expect(out).toContain('saved for every runtime');
            expect(out).toContain('The installation owner has acknowledged it.');
        });

        test('open, not durable and not acknowledged; missing; unreadable', async () => {
            h['get-stop-status'].mockResolvedValue(
                invalid({
                    success: true,
                    fence: {
                        state: 'ok',
                        stopEpoch: 3,
                        blocked: false,
                        lastStop: { requestId: 'r', at: 100, durable: false },
                        lastArm: null,
                    },
                    durable: false,
                    ownerAcknowledged: false,
                }),
            );
            await cmd.stopStatusCommand([]);
            expect(text('info')).toContain('Stop fence: epoch 3, open.');
            expect(text('info')).toContain('only this runtime stopped');
            expect(text('info')).toContain('has not acknowledged it');
            h['get-stop-status'].mockResolvedValue(
                invalid({
                    success: true,
                    fence: { state: 'ok', stopEpoch: 0, blocked: false, lastStop: null, lastArm: null },
                    durable: null,
                    ownerAcknowledged: null,
                }),
            );
            logger.__calls.length = 0;
            await cmd.stopStatusCommand([]);
            expect(text('info')).toContain('No Stop has been recorded.');
            expect(text('info')).toContain('not known whether the installation owner');
            h['get-stop-status'].mockResolvedValue(
                invalid({ success: true, fence: { state: 'missing' }, durable: null, ownerAcknowledged: null }),
            );
            logger.__calls.length = 0;
            await cmd.stopStatusCommand([]);
            expect(text('info')).toContain('Stop fence: not created yet.');
            h['get-stop-status'].mockResolvedValue(
                invalid({
                    success: true,
                    fence: { state: 'unreadable', reason: 'malformed' },
                    durable: null,
                    ownerAcknowledged: null,
                }),
            );
            logger.__calls.length = 0;
            await expect(cmd.stopStatusCommand([])).resolves.toBe(1);
            expect(text('error')).toContain('Stop fence cannot be read (malformed)');
        });

        test('a failure exits 1 and extra arguments fail plainly', async () => {
            h['get-stop-status'].mockResolvedValue(invalid(failure));
            await expect(cmd.stopStatusCommand([])).resolves.toBe(1);
            logger.__calls.length = 0;
            await expect(cmd.stopStatusCommand(['now'])).resolves.toBe(1);
            wrong();
        });
    });
});
