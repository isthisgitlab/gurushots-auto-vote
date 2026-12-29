/**
 * Release-pipeline invariants of the GitHub workflows: the Android keystore is
 * only ever in the signing job, a release is pushed before it is published,
 * the bump type comes from the commit subject, and every action is pinned.
 * The workflows are parsed, and the version-bump script is run, not grepped.
 */

import { parse } from 'yaml';
import { isPlainObject } from '../src/ts/core/plainObject';
import { LINK_VERSION } from '../src/ts/core/remote/protocol';

const { execFileSync, spawnSync } = jest.requireActual<typeof import('node:child_process')>('node:child_process');
const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
const os = jest.requireActual<typeof import('node:os')>('node:os');
const path = jest.requireActual<typeof import('node:path')>('node:path');
const vm = jest.requireActual<typeof import('node:vm')>('node:vm');

interface Step {
    name?: string;
    uses?: string;
    run?: string;
    shell?: string;
    if?: string;
    id?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
    'working-directory'?: string;
}

interface Job {
    name?: string;
    environment?: string;
    needs?: string | string[];
    if?: string;
    env?: Record<string, string>;
    permissions?: Record<string, string>;
    outputs?: Record<string, string>;
    strategy?: { matrix?: { include?: Array<{ language?: string }> } };
    'runs-on'?: string;
    'timeout-minutes'?: number;
    steps: Step[];
}

interface Workflow {
    jobs: Record<string, Job>;
}

const root = path.join(__dirname, '..');
const text = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

const isWorkflow = (value: unknown): value is Workflow => isPlainObject(value) && isPlainObject(value.jobs);

const load = (file: string): Workflow => {
    const parsed: unknown = parse(text(file));
    if (!isWorkflow(parsed)) throw new Error(`${file} has no jobs`);
    return parsed;
};

const needsOf = (job: Job) => (typeof job.needs === 'string' ? [job.needs] : (job.needs ?? []));
const stepNamed = (job: Job, name: string) => {
    const step = job.steps.find((candidate) => candidate.name === name);
    if (!step) throw new Error(`no step named ${name}`);
    return step;
};
const indexOfStep = (job: Job, name: string) => job.steps.indexOf(stepNamed(job, name));

const build = load('.github/workflows/build.yml');
const testWorkflow = load('.github/workflows/test.yml');
const codeqlWorkflow = load('.github/workflows/codeql.yml');
const desktopActionFile: unknown = parse(text('.github/actions/build-desktop/action.yml'));
if (
    !isPlainObject(desktopActionFile) ||
    !isPlainObject(desktopActionFile.runs) ||
    !Array.isArray(desktopActionFile.runs.steps)
) {
    throw new Error('The desktop action has no steps');
}
const desktopAction: Job = { steps: desktopActionFile.runs.steps as Step[] };
const SHA_PIN = /^[^@]+@[0-9a-f]{40}$/;

test.each([
    ['Windows', 'pwsh', '${env:PLATFORM}'],
    ['Linux', 'bash', '${PLATFORM}'],
    ['macOS', 'bash', '${PLATFORM}'],
])('uses the native packaging shell on %s', (runnerOS, shell, platform) => {
    const resolve = (value: string | undefined) =>
        value?.replace(/\$\{\{\s*(.*?)\s*\}\}/g, (_match, expression: string) =>
            String(vm.runInNewContext(expression, { runner: { os: runnerOS } })),
        );
    const full = stepNamed(desktopAction, 'Build Electron app');
    const lite = stepNamed(desktopAction, 'Build lite Electron app');
    expect(resolve(full.shell)).toBe(shell);
    expect(resolve(lite.shell)).toBe(shell);
    expect(resolve(full.run)).toBe(`pnpm "build:${platform}"`);
    expect(resolve(lite.run)).toBe(`pnpm "build:${platform}:lite"`);
});

describe('optional release attempts', () => {
    const success = { result: 'success', outputs: {} };
    const requiredBuilds = {
        build: success,
        'build-cli-arm': success,
        'sign-android': success,
        'version-bump': success,
        'remote-page': success,
    };
    const evaluate = (expression: string, context: object): unknown => {
        const source = expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replace(/\.([a-z]+(?:-[a-z]+)+)/g, '["$1"]');
        return vm.runInNewContext(source, context);
    };
    const condition = (job: string, context: object) => evaluate(build.jobs[job].if ?? 'true', context) === true;

    test.each([
        ['retry-mac', 'build-mac', 'artifact-id'],
        ['retry-attest', 'attest', 'attestation-id'],
    ])('%s runs only when the first attempt did not deliver', (job, first, output) => {
        const run = (result: string, value: string, cancelled = false) =>
            condition(job, {
                github: { event_name: 'push' },
                needs: {
                    [first]: { result, outputs: { [output]: value } },
                    'version-bump': success,
                    'select-release': success,
                },
                cancelled: () => cancelled,
            });
        expect(run('success', '123')).toBe(false);
        expect(run('failure', '')).toBe(true);
        expect(run('cancelled', '')).toBe(true);
        expect(run('success', '')).toBe(true);
        expect(run('skipped', '')).toBe(false);
        expect(run('failure', '', true)).toBe(false);
    });

    test('a manual dispatch cannot start the automatic macOS retry', () => {
        expect(
            condition('retry-mac', {
                github: { event_name: 'workflow_dispatch' },
                needs: {
                    'version-bump': success,
                    'build-mac': { result: 'failure', outputs: { 'artifact-id': '' } },
                },
                cancelled: () => false,
            }),
        ).toBe(false);
    });

    test.each(['build', 'build-cli-arm', 'sign-android', 'version-bump', 'remote-page'])(
        'requires %s to succeed even when optional macOS jobs fail',
        (job) => {
            const needs = {
                ...requiredBuilds,
                'build-mac': { result: 'cancelled' },
                'retry-mac': { result: 'failure' },
            };
            const run = (dependencies: object, cancelled = false) =>
                condition('select-release', {
                    github: { event_name: 'push' },
                    needs: dependencies,
                    cancelled: () => cancelled,
                });
            expect(run(needs)).toBe(true);
            expect(run({ ...needs, [job]: { result: 'failure' } })).toBe(false);
            expect(run({ ...needs, [job]: { result: 'skipped' } })).toBe(false);
            expect(run(needs, true)).toBe(false);
        },
    );

    test('attestation runs after successful release selection even when the macOS retry was skipped', () => {
        const github = { event_name: 'push' };
        const selected = condition('select-release', {
            github,
            needs: { ...requiredBuilds, 'build-mac': success, 'retry-mac': { result: 'skipped' } },
            cancelled: () => false,
        });
        expect(selected).toBe(true);
        // The local evaluator runs only the written expression. This status check suppresses GitHub's implicit success().
        expect(build.jobs.attest.if).toContain('!cancelled()');
        const run = (selection: string, cancelled = false) =>
            condition('attest', {
                github,
                needs: { 'select-release': { result: selection } },
                cancelled: () => cancelled,
            });
        expect(run('success')).toBe(true);
        expect(run('failure')).toBe(false);
        expect(run('skipped')).toBe(false);
        expect(run('success', true)).toBe(false);
    });

    test('publication permits two unsuccessful attestation attempts only after required jobs passed', () => {
        const needs = {
            'select-release': success,
            'bookmarklet-pack': { result: 'skipped' },
            attest: { result: 'failure' },
            'retry-attest': { result: 'cancelled' },
        };
        expect(
            condition('create-release', { needs, github: { ref_name: 'develop' }, vars: {}, cancelled: () => false }),
        ).toBe(true);
        expect(
            condition('create-release', { needs, github: { ref_name: 'develop' }, vars: {}, cancelled: () => true }),
        ).toBe(false);
        expect(
            condition('create-release', {
                needs: { ...needs, 'select-release': { result: 'skipped' } },
                github: { ref_name: 'develop' },
                vars: {},
                cancelled: () => false,
            }),
        ).toBe(false);
    });

    test.each([
        ['push', 'master', true],
        ['push', 'develop', false],
        ['workflow_dispatch', 'master', false],
    ])('selects the bookmarklet build and preflight for %s on %s', (event_name, ref_name, expected) => {
        const context = { github: { event_name, ref_name } };
        expect(condition('bookmarklet-pack', context)).toBe(expected);
        expect(condition('bookmarklet-signer-check', context)).toBe(expected);
    });

    test.each([
        ['success', 'success', 'success', true, true],
        ['skipped', 'success', 'success', false, false],
        ['failure', 'success', 'success', false, false],
        ['success', 'failure', 'skipped', false, false],
        ['success', 'success', 'failure', true, false],
        ['success', 'success', 'skipped', true, false],
    ])('checks master packaging (%s), preflight (%s), and signing (%s)', (pack, preflight, sign, create, publish) => {
        const context = {
            github: { ref_name: 'master' },
            cancelled: () => false,
            needs: {
                'select-release': success,
                'bookmarklet-pack': { result: pack },
                'bookmarklet-signer-check': { result: preflight },
                'sign-bookmarklet': { result: sign },
                'create-release': { result: create ? 'success' : 'skipped', outputs: { published: 'false' } },
            },
        };
        expect(condition('create-release', context)).toBe(create);
        expect(condition('publish-release', context)).toBe(publish);
        expect(condition('sign-bookmarklet', context)).toBe(create);
    });

    test('develop publication has no bookmarklet signing dependency', () => {
        const context = {
            github: { ref_name: 'develop' },
            cancelled: () => false,
            needs: {
                'bookmarklet-pack': { result: 'skipped' },
                'sign-bookmarklet': { result: 'skipped' },
                'create-release': { result: 'success', outputs: { published: 'false' } },
            },
        };
        expect(condition('publish-release', context)).toBe(true);
        expect(condition('sign-bookmarklet', context)).toBe(false);
    });

    test('signs after successful release preparation despite skipped or canceled optional ancestors', () => {
        const context = {
            github: { ref_name: 'master' },
            cancelled: () => false,
            needs: {
                'bookmarklet-pack': success,
                'create-release': { result: 'success', outputs: { published: 'false' } },
            },
        };
        // A status check replaces GitHub's implicit success() across upstream jobs.
        expect(build.jobs['sign-bookmarklet'].if).toContain('!cancelled()');
        expect(condition('sign-bookmarklet', context)).toBe(true);
        expect(condition('sign-bookmarklet', { ...context, cancelled: () => true })).toBe(false);
    });

    test('only a successful macOS attempt contributes its artifact', () => {
        const expression = stepNamed(build.jobs['select-release'], 'Select the completed macOS artifact').env
            ?.MAC_ARTIFACT_ID;
        if (!expression) throw new Error('The macOS artifact selection is missing');
        const run = (first: string, retry: string) =>
            evaluate(expression, {
                needs: {
                    'build-mac': { result: first, outputs: { 'artifact-id': '101' } },
                    'retry-mac': { result: retry, outputs: { 'artifact-id': '102' } },
                },
            });
        expect(run('success', 'skipped')).toBe('101');
        expect(run('cancelled', 'success')).toBe('102');
        expect(run('failure', 'failure')).toBe('');
    });

    test.each([
        ['success', 'a', 'skipped', '', false],
        ['failure', '', 'success', 'b', false],
        ['failure', '', 'cancelled', '', true],
        ['success', '', 'success', '', true],
    ])('derives pending attestation from attempt results (%s, %s, %s, %s)', (first, a, retry, b, pending) => {
        const expression = build.jobs['create-release'].env?.ATTEST_PENDING;
        if (!expression) throw new Error('The pending attestation check is missing');
        expect(
            evaluate(expression, {
                needs: {
                    attest: { result: first, outputs: { 'attestation-id': a } },
                    'retry-attest': { result: retry, outputs: { 'attestation-id': b } },
                },
            }),
        ).toBe(pending);
    });

    test('a manual write requires a successful repair attestation from master', () => {
        const run = (ref: string, result: string) =>
            condition('complete-release', {
                github: { event_name: 'workflow_dispatch', ref },
                needs: { 'attest-repair': { result } },
                cancelled: () => false,
            });
        expect(run('refs/heads/master', 'success')).toBe(true);
        expect(run('refs/heads/master', 'failure')).toBe(false);
        expect(run('refs/tags/v1.2.3', 'success')).toBe(false);
    });
});

describe('Linux ARM release artifacts', () => {
    test.each(['', 'develop-'])('selects the intended files with prefix %s', (prefix) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'arm-artifacts-'));
        const binaries = [
            'GuruShotsAutoVote-v1.16.0-arm64.AppImage',
            'lite/GuruShotsAutoVote-v1.16.0-arm64-lite.AppImage',
            'cli/gurucli-v1.16.0-linux-arm',
            'cli/gurucli-v1.16.0-linux-arm-lite',
        ];
        const manifests = ['latest-linux-arm64.yml', 'lite/lite-linux-arm64.yml'];
        const files = [...binaries, ...manifests];
        try {
            for (const file of [...files, 'unrelated.txt']) {
                const output = path.join(directory, 'build', file);
                fs.mkdirSync(path.dirname(output), { recursive: true });
                fs.writeFileSync(output, 'fixture');
            }
            const upload = stepNamed(build.jobs['build-cli-arm'], 'Upload Linux ARM artifacts');
            expect(upload.with?.name).toBe(
                "${{ needs.version-bump.outputs.is-beta == 'true' && 'develop-linux-arm-builds' || 'linux-arm-builds' }}",
            );
            const uploadPatterns = upload.with?.path;
            if (typeof uploadPatterns !== 'string') throw new Error('Upload has no path patterns');
            const uploaded = fs.globSync(uploadPatterns.trim().split('\n'), { cwd: directory }).sort();

            const artifact = `artifacts/${prefix}linux-arm-builds`;
            for (const file of [...files, 'unrelated.txt']) {
                const destination = path.join(directory, artifact, file);
                fs.mkdirSync(path.dirname(destination), { recursive: true });
                fs.copyFileSync(path.join(directory, 'build', file), destination);
            }
            const attestPatterns = stepNamed(build.jobs.attest, 'Attest build provenance').with?.['subject-path'];
            const releasePatterns = stepNamed(build.jobs['publish-release'], 'Create Release').with?.files;
            if (typeof attestPatterns !== 'string' || typeof releasePatterns !== 'string')
                throw new Error('Release or attestation has no path patterns');
            const attestExpression = "${{ needs.version-bump.outputs.is-beta == 'true' && 'develop-' || '' }}";
            const releaseExpression = '${{ steps.release_vars.outputs.ARTIFACT_PREFIX }}';
            const match = (patterns: string, expression: string) =>
                fs
                    .globSync(
                        patterns
                            .trim()
                            .split('\n')
                            .map((pattern) => pattern.replace(expression, prefix)),
                        {
                            cwd: directory,
                        },
                    )
                    .sort();
            const expected = (names: string[], base: string) => names.map((file) => path.join(base, file)).sort();

            expect(uploaded).toEqual(expected(files, 'build'));
            expect(match(attestPatterns, attestExpression)).toEqual(expected(binaries, artifact));
            expect(match(releasePatterns, releaseExpression)).toEqual(expected(files, artifact));
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    });
});

describe('every workflow action', () => {
    const files = fs.readdirSync(path.join(root, '.github', 'workflows')).filter((file) => file.endsWith('.yml'));

    test.each(files)('%s pins each external action by commit SHA', (file) => {
        const unpinned = Object.values(load(`.github/workflows/${file}`).jobs).flatMap((job) =>
            job.steps.flatMap((step) =>
                step.uses && !step.uses.startsWith('./') && !SHA_PIN.test(step.uses) ? [step.uses] : [],
            ),
        );
        expect(unpinned).toEqual([]);
    });
});

describe('Gradle wrapper validation', () => {
    test.each([
        ['build.yml', build],
        ['test.yml', testWorkflow],
    ])('%s validates the wrapper before every job that runs it', (_file, workflow) => {
        const gradleJobs = Object.entries(workflow.jobs).filter(([, job]) =>
            job.steps.some((step) => step.run?.includes('./gradlew')),
        );
        expect(gradleJobs.length).toBeGreaterThan(0);
        for (const [, job] of gradleJobs) {
            const validation = job.steps.findIndex((step) =>
                step.uses?.startsWith('gradle/actions/wrapper-validation@'),
            );
            const firstGradle = job.steps.findIndex((step) => step.run?.includes('./gradlew'));
            expect(validation).toBeGreaterThanOrEqual(0);
            expect(validation).toBeLessThan(firstGradle);
            expect(job.steps[validation].uses).toMatch(SHA_PIN);
        }
    });
});

describe('Gradle dependency verification', () => {
    const HINT = './.github/actions/gradle-verification-hint';

    test.each([
        ['build.yml', build],
        ['test.yml', testWorkflow],
        ['codeql.yml', codeqlWorkflow],
    ])('%s explains a failed dependency check before every job that runs gradle', (_file, workflow) => {
        const gradleJobs = Object.values(workflow.jobs).filter((job) =>
            job.steps.some((step) => step.run?.includes('./gradlew')),
        );
        expect(gradleJobs.length).toBeGreaterThan(0);
        for (const job of gradleJobs) {
            const hint = job.steps.findIndex((step) => step.uses === HINT);
            expect(hint).toBeGreaterThanOrEqual(0);
            expect(hint).toBeLessThan(job.steps.findIndex((step) => step.run?.includes('./gradlew')));
            const validation = job.steps.findIndex((step) =>
                step.uses?.startsWith('gradle/actions/wrapper-validation@'),
            );
            // Where the wrapper is validated, the hint comes straight after it.
            if (validation >= 0) expect(hint).toBe(validation + 1);
        }
    });

    test('the hint names the regeneration script, and the checksums file it requires exists', () => {
        const action = text('.github/actions/gradle-verification-hint/action.yml');
        const init = text('.github/actions/gradle-verification-hint/dependency-verification-hint.init.gradle');
        for (const content of [action, init]) {
            expect(content).toContain('scripts/android-verification-metadata.sh');
            expect(content).toContain('android/gradle/verification-metadata.xml');
        }
        expect(init).toContain('Dependency verification failed');
        expect(fs.existsSync(path.join(root, 'scripts', 'android-verification-metadata.sh'))).toBe(true);
        const metadata = text('android/gradle/verification-metadata.xml');
        expect(metadata).toContain('<verify-metadata>true</verify-metadata>');
        expect(metadata).toMatch(/aapt2-[\d.-]+-linux\.jar/);
        expect(metadata).toMatch(/aapt2-[\d.-]+-osx\.jar/);
    });
});

describe('Dependabot workflow-only CI classification', () => {
    const classifier = (workflow: Workflow) => workflow.jobs['classify-dependabot-workflow-pr'];
    const fullChecks = (step: Step) => step.if ?? '';
    const runsCodeqlLanguageAnalysis = ({
        classificationResult,
        codeqlChanged,
        language,
        workflowOnly,
    }: {
        classificationResult: string;
        codeqlChanged?: string;
        language: string;
        workflowOnly?: string;
    }) =>
        language === 'actions' ||
        classificationResult !== 'success' ||
        workflowOnly !== 'true' ||
        codeqlChanged !== 'false';

    test.each([
        ['Test', testWorkflow],
        ['CodeQL', codeqlWorkflow],
    ])('%s uses the PR author and read-only classifier permissions', (_name, workflow) => {
        const job = classifier(workflow);
        expect(job.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
        expect(job.outputs).toEqual({
            workflow_only: '${{ steps.classify.outputs.workflow_only }}',
            codeql_changed: '${{ steps.classify.outputs.codeql_changed }}',
        });
        const step = stepNamed(job, 'Classify Dependabot workflow-only PR');
        expect(step.env?.PR_AUTHOR).toBe('${{ github.event.pull_request.user.login }}');
        expect(JSON.stringify(step.env)).not.toContain('github.actor');
        expect(stepNamed(job, 'Checkout classifier').with?.ref).toBe(
            '${{ github.event.pull_request.base.sha || github.sha }}',
        );
    });

    test('keeps the main Test check unconditional while skipped checks finish successfully', () => {
        expect(testWorkflow.jobs.test.needs).toBeUndefined();
        expect(testWorkflow.jobs.test.if).toBeUndefined();

        for (const [name, summary] of [
            ['android', 'Android checks skipped for Dependabot workflow-only PR'],
            ['typecheck', 'Type-check skipped for Dependabot workflow-only PR'],
            ['knip', 'Knip skipped for Dependabot workflow-only PR'],
        ]) {
            const job = testWorkflow.jobs[name];
            expect(needsOf(job)).toEqual(['classify-dependabot-workflow-pr']);
            expect(job.if).toBe('${{ !cancelled() }}');
            expect(stepNamed(job, summary).if).toContain("env.RUN_FULL_CHECKS != 'true'");
        }
    });

    test('runs Test checks when classification fails or an output is missing', () => {
        for (const [jobName, stepName] of [
            ['android', 'Run Android unit tests with coverage'],
            ['typecheck', 'Type-check'],
            ['knip', 'Dead-code / unused-dependency check'],
        ]) {
            const job = testWorkflow.jobs[jobName];
            expect(fullChecks(stepNamed(job, stepName))).toContain("env.RUN_FULL_CHECKS == 'true'");
            expect(job.env?.RUN_FULL_CHECKS).toContain("result != 'success'");
            expect(job.env?.RUN_FULL_CHECKS).toContain("outputs.workflow_only != 'true'");
        }
        expect(needsOf(testWorkflow.jobs['coverage-finish'])).toContain('classify-dependabot-workflow-pr');
        expect(
            stepNamed(testWorkflow.jobs['coverage-finish'], 'Finish Coveralls parallel build').with?.carryforward,
        ).toContain("outputs.workflow_only == 'true'");
    });

    test('keeps all CodeQL languages and names while only allowing Actions analysis for a skipped PR', () => {
        const analyze = codeqlWorkflow.jobs.analyze;
        expect(analyze.name).toBe('Analyze (${{ matrix.language }})');
        expect(analyze.strategy?.matrix?.include?.map((entry) => entry.language)).toEqual([
            'javascript-typescript',
            'java-kotlin',
            'actions',
        ]);
        expect(needsOf(analyze)).toEqual(['classify-dependabot-workflow-pr']);
        expect(analyze.if).toBe('${{ !cancelled() }}');

        for (const stepName of ['Checkout code', 'Initialize CodeQL', 'Perform CodeQL analysis']) {
            const condition = fullChecks(stepNamed(analyze, stepName));
            expect(condition).toContain("env.RUN_LANGUAGE_ANALYSIS == 'true'");
        }
        expect(analyze.env?.RUN_LANGUAGE_ANALYSIS).toContain("matrix.language == 'actions'");
        expect(analyze.env?.RUN_LANGUAGE_ANALYSIS).toContain("result != 'success'");
        expect(analyze.env?.RUN_LANGUAGE_ANALYSIS).toContain("outputs.workflow_only != 'true'");
        expect(analyze.env?.RUN_LANGUAGE_ANALYSIS).toContain("outputs.codeql_changed != 'false'");
        const summary = stepNamed(analyze, 'CodeQL language analysis skipped for Dependabot workflow-only PR').if ?? '';
        expect(summary).toContain("matrix.language != 'actions'");
        expect(summary).toContain("env.RUN_LANGUAGE_ANALYSIS != 'true'");
    });

    test.each([
        ['normal source-language skip', 'success', 'true', 'false', 'javascript-typescript', false],
        ['missing CodeQL output', 'success', 'true', undefined, 'javascript-typescript', true],
        ['missing workflow-only output', 'success', undefined, 'false', 'java-kotlin', true],
        ['failed classification', 'failure', 'true', 'false', 'java-kotlin', true],
        ['CodeQL workflow changed', 'success', 'true', 'true', 'javascript-typescript', true],
        ['Actions analysis', 'success', 'true', 'false', 'actions', true],
    ])(
        '%s selects the required CodeQL outcome',
        (_scenario, classificationResult, workflowOnly, codeqlChanged, language, runs) => {
            expect(runsCodeqlLanguageAnalysis({ classificationResult, workflowOnly, codeqlChanged, language })).toBe(
                runs,
            );
        },
    );
});

describe('Turbo workflow cache contracts', () => {
    test('partitions every matrix build cache and restores Turbo cache in the standalone validation jobs', () => {
        const desktop = stepNamed(desktopAction, 'Setup build environment');
        expect(desktop.with?.['turbo-cache-scope']).toBe('desktop-${{ inputs.platform }}-${{ inputs.variant }}');

        const codeql = stepNamed(codeqlWorkflow.jobs.analyze, 'Setup build environment');
        expect(codeql.with?.['turbo-cache-scope']).toBe('codeql-${{ matrix.language }}-${{ matrix.build-mode }}');

        for (const [jobName, scope] of [
            ['test', 'test'],
            ['android', 'android'],
            ['typecheck', 'typecheck'],
            ['knip', 'knip'],
        ]) {
            const setup = stepNamed(testWorkflow.jobs[jobName], 'Setup build environment');
            expect(setup.uses).toBe('./.github/actions/setup-build');
            expect(setup.with?.['turbo-cache-scope']).toBe(scope);
        }
    });

    test('keeps credentials task-scoped and outside Turbo hash inputs', () => {
        const config = text('turbo.json');
        expect(config).toContain('"passThroughEnv": ["GH_TOKEN"]');
        expect(config).toContain('"passThroughEnv": ["GITHUB_TOKEN"]');
        expect(config).toContain('"passThroughEnv": ["ANDROID_HOME", "ANDROID_SDK_ROOT", "JAVA_HOME"]');
        expect(config).not.toMatch(/"env":\s*\[[^\]]*(GH_TOKEN|GITHUB_TOKEN|ANDROID_HOME|ANDROID_SDK_ROOT|JAVA_HOME)/);
    });

    test('uses gitignore-aware conservative inputs for validation tasks', () => {
        const parsed: unknown = JSON.parse(text('turbo.json'));
        if (!isPlainObject(parsed) || !isPlainObject(parsed.tasks)) throw new Error('turbo.json has no task mapping');

        for (const taskName of ['validate:test', 'validate:coverage']) {
            const task = parsed.tasks[taskName];
            if (!isPlainObject(task) || !Array.isArray(task.inputs)) throw new Error(`${taskName} has no inputs`);
            expect(task.inputs).toEqual(['$TURBO_DEFAULT$']);
        }
    });

    test('caches deterministic raw pure checks with gitignore-aware inputs', () => {
        const parsed: unknown = JSON.parse(text('turbo.json'));
        if (!isPlainObject(parsed) || !isPlainObject(parsed.tasks)) throw new Error('turbo.json has no task mapping');

        for (const taskName of ['validate:format', 'validate:readme', 'validate:lexicon']) {
            const task = parsed.tasks[taskName];
            if (!isPlainObject(task)) throw new Error(`${taskName} has no task configuration`);
            expect(task.inputs).toEqual(['$TURBO_DEFAULT$']);
            expect(task.outputs).toEqual([]);
        }

        const lexiconTask = parsed.tasks['validate:lexicon'];
        if (!isPlainObject(lexiconTask)) throw new Error('validate:lexicon has no task configuration');
        expect(lexiconTask.dependsOn).toEqual(['build:lexicon']);
    });

    test('keeps public pure-check aliases separate from their raw Turbo tasks', () => {
        const manifest: unknown = JSON.parse(text('package.json'));
        if (!isPlainObject(manifest) || !isPlainObject(manifest.scripts))
            throw new Error('package.json has no scripts');

        expect(manifest.scripts['format:check']).toBe('pnpm run turbo run validate:format');
        expect(manifest.scripts['verify:readme']).toBe('pnpm run turbo run validate:readme');
        expect(manifest.scripts['verify:lexicon']).toBe('pnpm run turbo run validate:lexicon');
        expect(manifest.scripts['validate:format']).toBe('prettier --check .');
        expect(manifest.scripts['validate:readme']).toBe('node --import tsx scripts/readme-version.ts --check');
        expect(manifest.scripts['validate:lexicon']).toBe('node --import tsx scripts/validate-lexicon.ts');
    });

    test('uses one shared CSS producer for every renderer assembly', () => {
        const parsed: unknown = JSON.parse(text('turbo.json'));
        if (!isPlainObject(parsed) || !isPlainObject(parsed.tasks)) throw new Error('turbo.json has no task mapping');

        const stylesheet = parsed.tasks['bundle:css'];
        if (!isPlainObject(stylesheet)) throw new Error('bundle:css has no task configuration');
        expect(stylesheet.outputs).toEqual(['out/renderer/styles.css']);
        expect(stylesheet.env).toEqual(['NODE_ENV']);
        expect(parsed.tasks['bundle:css-full']).toBeUndefined();
        expect(parsed.tasks['bundle:css-lite']).toBeUndefined();

        const stylesheetAssembly = parsed.tasks['assemble:css'];
        if (!isPlainObject(stylesheetAssembly)) throw new Error('assemble:css has no task configuration');
        expect(stylesheetAssembly.dependsOn).toEqual(['bundle:css']);
        expect(stylesheetAssembly.cache).toBe(false);

        for (const taskName of [
            'assemble:renderer-full',
            'assemble:renderer-lite',
            'assemble:compat-full',
            'assemble:compat-lite',
        ]) {
            const task = parsed.tasks[taskName];
            if (!isPlainObject(task) || !Array.isArray(task.dependsOn))
                throw new Error(`${taskName} has no dependencies`);
            expect(task.dependsOn).toContain('bundle:css');
        }
    });

    test('keeps public CSS compatibility staging separate from the cached producer', () => {
        const manifest: unknown = JSON.parse(text('package.json'));
        if (!isPlainObject(manifest) || !isPlainObject(manifest.scripts))
            throw new Error('package.json has no scripts');

        expect(manifest.scripts['assemble:css']).toBe('node --import tsx scripts/build-react.ts --assemble=css');
        expect(manifest.scripts['build:css']).toBe('pnpm run turbo run assemble:css');
    });

    test('passes Wayland display only to GUI tasks that launch Electron', () => {
        const parsed: unknown = JSON.parse(text('turbo.json'));
        if (!isPlainObject(parsed) || !isPlainObject(parsed.tasks)) throw new Error('turbo.json has no task mapping');

        const taskNames = ['start:electron', 'dev:electron', 'dev:no-watch:electron'];
        for (const taskName of taskNames) {
            const task = parsed.tasks[taskName];
            if (!isPlainObject(task)) throw new Error(`${taskName} has no task configuration`);
            expect(task.passThroughEnv).toEqual(['WAYLAND_DISPLAY']);
        }

        const passthroughTasks = Object.entries(parsed.tasks)
            .flatMap(([taskName, task]) =>
                isPlainObject(task) &&
                Array.isArray(task.passThroughEnv) &&
                task.passThroughEnv.includes('WAYLAND_DISPLAY')
                    ? [taskName]
                    : [],
            )
            .sort();
        expect(passthroughTasks).toEqual([...taskNames].sort());
    });

    test('excludes the ignored embedding download from broad script task inputs', () => {
        const parsed: unknown = JSON.parse(text('turbo.json'));
        if (!isPlainObject(parsed) || !isPlainObject(parsed.tasks)) throw new Error('turbo.json has no task mapping');

        for (const task of ['bundle:renderer-full', 'bundle:renderer-lite', 'build:lexicon', 'build:notices']) {
            const config = parsed.tasks[task];
            if (!isPlainObject(config) || !Array.isArray(config.inputs)) throw new Error(`${task} has no inputs`);
            expect(config.inputs).toContain('!scripts/.cache/**');
        }
    });

    test('excludes the ignored embedding download from validation task inputs', () => {
        const parsed: unknown = JSON.parse(text('turbo.json'));
        if (!isPlainObject(parsed) || !isPlainObject(parsed.tasks)) throw new Error('turbo.json has no task mapping');

        const requiredInputs = {
            'validate:lint': ['src/**', 'scripts/**', '.oxlintrc.json', 'tsconfig.json'],
            'validate:typecheck': ['src/**', 'scripts/**', 'tsconfig.json'],
            'validate:knip': ['src/**', 'scripts/**', 'knip.json'],
        };

        for (const [taskName, expectedInputs] of Object.entries(requiredInputs)) {
            const config = parsed.tasks[taskName];
            if (!isPlainObject(config) || !Array.isArray(config.inputs)) throw new Error(`${taskName} has no inputs`);
            expect(config.inputs).toContain('!scripts/.cache/**');
            for (const input of expectedInputs) expect(config.inputs).toContain(input);
        }
    });
});

describe('Android signing', () => {
    const secretsIn = (job: Job) => JSON.stringify(job).match(/secrets\.[A-Z_]+/g) ?? [];

    test('the build job builds unsigned and sees no secret', () => {
        const job = build.jobs['build-android'];
        expect(secretsIn(job)).toEqual([]);
        const gradle = job.steps.map((step) => step.run ?? '').join('\n');
        expect(gradle).toContain('./gradlew assembleRelease)');
        expect(gradle).not.toMatch(/signing|KEYSTORE|KEY_/);
        expect(gradle).toContain('app-release-unsigned.apk');
        expect(job.steps.some((step) => step.run?.includes('release.jks'))).toBe(false);
    });

    test('only the signing job reads the keystore secrets', () => {
        const readers = Object.entries(build.jobs)
            .filter(([, job]) => secretsIn(job).some((secret) => secret.startsWith('secrets.ANDROID_')))
            .map(([name]) => name);
        expect(readers).toEqual(['sign-android']);
    });

    test('the signing job runs after the build and before attestation and release', () => {
        expect(needsOf(build.jobs['sign-android'])).toContain('build-android');
        expect(needsOf(build.jobs.attest)).toContain('sign-android');
        expect(needsOf(build.jobs['create-release'])).toContain('sign-android');
        expect(needsOf(build.jobs.attest)).not.toContain('build-android');
        expect(needsOf(build.jobs['create-release'])).not.toContain('build-android');
    });

    test('the signing job pins the certificate, fails when the pin is unset, and deletes the key always', () => {
        const job = build.jobs['sign-android'];
        expect(job.env).toHaveProperty('ANDROID_CERT_SHA256');
        const signing = stepNamed(job, 'Align, sign and verify APKs');
        expect(signing.run).toContain('zipalign');
        expect(signing.run).toContain('apksigner" sign');
        expect(signing.run).toContain('apksigner" verify --print-certs');
        expect(signing.run).toMatch(/\[ -z "\$ANDROID_CERT_SHA256" \][\s\S]*exit 1/);
        expect(signing.run).toMatch(/"\$ACTUAL" != "\$EXPECTED"/);
        const cleanup = stepNamed(job, 'Delete keystore');
        expect(cleanup.if).toBe('always()');
        expect(indexOfStep(job, 'Delete keystore')).toBeGreaterThan(indexOfStep(job, 'Align, sign and verify APKs'));
        expect(indexOfStep(job, 'Upload signed Android artifact')).toBeGreaterThan(indexOfStep(job, 'Delete keystore'));
    });

    test('the signed APKs keep the artifact and file names the release lists', () => {
        const upload = stepNamed(build.jobs['sign-android'], 'Upload signed Android artifact');
        expect(upload.with?.name).toContain('android-builds');
        expect(upload.with?.path).toBe('signed/GuruShotsAutoVote-v*.apk');
        const files = String(stepNamed(build.jobs['publish-release'], 'Create Release').with?.files);
        expect(files).toContain('android-builds/GuruShotsAutoVote-v*.apk');
    });

    test('the release ships the phone page and its checksum from the remote-page job, named by link version', () => {
        const files = String(stepNamed(build.jobs['publish-release'], 'Create Release').with?.files);
        expect(files).toContain('artifacts/remote-page/remote-page-v*.zip');
        expect(files).toContain('artifacts/remote-page/remote-page-v*.zip.sha256');
        // The zip carries the one link-version directory the build stages (dist/remote/v<N>/), built from the bumped package.
        const job = build.jobs['remote-page'];
        const preparation = stepNamed(job, 'Build the remote page').run ?? '';
        expect(preparation).toContain('pnpm run turbo run prepare:compat-full');
        const zipping = stepNamed(job, 'Zip the remote page with its checksum').run ?? '';
        expect(zipping).toContain('dist/remote/v*/');
        expect(zipping).toContain('-ne 1');
        expect(zipping).toContain('exit 1');
        expect(zipping).toContain('for REQUIRED in index.html remote-bundle.js styles.css THIRD_PARTY_NOTICES.txt');
        expect(zipping).toContain('"${DIRS[0]}/$REQUIRED"');
        expect(zipping).toContain('ZIP="remote-page-$NAME.zip"');
        expect(zipping).toContain('sha256sum "$ZIP" > "$ZIP.sha256"');
        // The name never reads the app version or a .ts file: the directory is the single source.
        expect(zipping).not.toContain('package.json');
        const upload = stepNamed(job, 'Upload remote page artifact');
        expect(upload.with?.name).toBe('remote-page');
        expect(String(upload.with?.path)).toContain('remote-page-v*.zip');
        expect(String(upload.with?.path)).toContain('remote-page-v*.zip.sha256');
    });

    test('the release and the attestation wait for the phone page, and the attestation signs its zip', () => {
        // Without the dependency a failed remote-page job would not hold the release back, and the
        // download in create-release would race the upload.
        expect(needsOf(build.jobs['create-release'])).toContain('remote-page');
        expect(needsOf(build.jobs.attest)).toContain('remote-page');
        const subjects = String(stepNamed(build.jobs.attest, 'Attest build provenance').with?.['subject-path']);
        expect(subjects).toContain('artifacts/remote-page/remote-page-v*.zip');
        // Only the zip is a subject: its checksum file is data about it, like the updater manifests.
        expect(subjects).not.toContain('remote-page-v*.zip.sha256');
    });
});

describe('release job', () => {
    const job = build.jobs['create-release'];
    const publisher = build.jobs['publish-release'];

    test('builds from the commit the binaries were built from', () => {
        expect(job.steps[0].with?.ref).toBe('${{ github.sha }}');
    });

    test('pushes the version bump to the branch before publishing, and stops if it is refused', () => {
        const push = stepNamed(job, 'Commit and push version bump');
        expect(needsOf(publisher)).toContain('create-release');
        expect(push.run).toContain('git push origin "HEAD:refs/heads/$REF_NAME"');
        expect(push.run).toMatch(/if ! git push[\s\S]*exit 1/);
        expect(push.run).toContain('git rev-parse HEAD');
        expect(push.env?.REF_NAME).toBe('${{ github.ref_name }}');
    });

    test('tags the bump commit and ships the third-party notices', () => {
        const release = stepNamed(publisher, 'Create Release');
        expect(release.with?.target_commitish).toBe('${{ steps.restored.outputs.commit }}');
        expect(stepNamed(job, 'Commit and push version bump').id).toBe('bump_commit');
        expect(String(release.with?.files)).toContain('src/assets/THIRD_PARTY_NOTICES.txt');
    });
});

describe('signed bookmarklet release', () => {
    const preflight = build.jobs['bookmarklet-signer-check'];

    test('checks the actual signer and cutover tag before the version bump can be pushed', () => {
        const signer = build.jobs['sign-bookmarklet'];
        const create = build.jobs['create-release'];
        const pack = build.jobs['bookmarklet-pack'];
        expect(preflight.environment).toBe('bookmarklet-signing');
        expect(signer.environment).toBe(preflight.environment);
        expect(needsOf(create)).toContain('bookmarklet-signer-check');
        expect(stepNamed(pack, 'Require both bookmarklet archives').run).toContain(
            'test -s bookmarklet-archive.json && test -s bookmarklet-model.tar.gz',
        );
        expect(stepNamed(create, 'Prepare release inventory').env?.REQUIRE_BOOKMARKLET).toBe(
            "${{ github.ref_name == 'master' }}",
        );
        expect(indexOfStep(create, 'Prepare release inventory')).toBeLessThan(
            indexOfStep(create, 'Commit and push version bump'),
        );
        const checkTag = stepNamed(preflight, 'Check first signed release').run ?? '';
        const run = (firstTag: string) =>
            spawnSync('bash', ['-c', checkTag], {
                env: { ...process.env, FIRST_SIGNED_TAG: firstTag, NEXT_TAG: 'v1.17.0' },
                encoding: 'utf8',
            });
        expect(run('v1.17.0').status).toBe(0);
        expect(run('').status).toBe(1);
    });

    test('the signing preflight validates P-256 key pairs and rejects missing or mismatched keys', () => {
        const { generateKeyPairSync } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
        const fixture = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        const { privateKey, publicKey } = fixture();
        const check = stepNamed(preflight, 'Check bookmarklet signing key pair').run ?? '';
        const run = (privatePem: string, publicPem: string) =>
            spawnSync('bash', ['-c', check], {
                env: { ...process.env, BOOKMARKLET_PRIVATE_KEY: privatePem, BOOKMARKLET_PUBLIC_KEY: publicPem },
                encoding: 'utf8',
            });
        const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
        const publicPem = publicKey.export({ type: 'spki', format: 'pem' });
        expect(run(privatePem, publicPem).status).toBe(0);
        expect(run('', publicPem).status).toBe(1);
        expect(run(privatePem, '').status).toBe(1);
        const mismatch = run(privatePem, fixture().publicKey.export({ type: 'spki', format: 'pem' }));
        expect(mismatch.status).toBe(1);
        expect(mismatch.stderr).not.toContain(privatePem);
    });

    test('Pages always invokes the signed master release verifier', () => {
        const pages = load('.github/workflows/pages.yml');
        const stage = stepNamed(pages.jobs.build, 'Stage the published master bookmarklet');
        expect(stage.if).toBeUndefined();
        expect(stage.with?.['public-key']).toBe('${{ vars.BOOKMARKLET_PUBLIC_KEY }}');
        const action = text('.github/actions/stage-pages-bookmarklet/action.yml');
        expect(action).toContain('run: bash .github/scripts/stage-signed-bookmarklet.sh');
        expect(action).not.toContain('inputs.signed');
    });

    test('signs the inventory-bound archive in a protected job before publication', () => {
        const signer = build.jobs['sign-bookmarklet'];
        const publisher = build.jobs['publish-release'];
        expect(needsOf(signer)).toContain('create-release');
        expect(needsOf(publisher)).toContain('sign-bookmarklet');
        expect(indexOfStep(signer, 'Verify release identity')).toBeLessThan(
            indexOfStep(signer, 'Sign validated bookmarklet'),
        );
        expect(stepNamed(signer, 'Verify release identity').run).toContain('Release inventory SHA-256: $INVENTORY_SHA');
        expect(stepNamed(signer, 'Sign validated bookmarklet').env?.BOOKMARKLET_PRIVATE_KEY).toBe(
            '${{ secrets.BOOKMARKLET_PRIVATE_KEY }}',
        );
        expect(stepNamed(publisher, 'Verify signed bookmarklet').env?.BOOKMARKLET_PUBLIC_KEY).toBe(
            '${{ vars.BOOKMARKLET_PUBLIC_KEY }}',
        );
        expect(indexOfStep(publisher, 'Verify signed bookmarklet')).toBeLessThan(
            indexOfStep(publisher, 'Create Release'),
        );
        expect(indexOfStep(publisher, 'Verify the uploaded bookmarklet manifest')).toBeLessThan(
            indexOfStep(publisher, 'Publish verified release draft'),
        );
    });
});

describe('release job: the version bump is idempotent', () => {
    const script = stepNamed(build.jobs['create-release'], 'Commit and push version bump').run ?? '';
    const BUMP_FILES = ['package.json', 'README.md', 'README.lv.md', 'docs/usage.md', 'docs/usage.lv.md'];

    const git = (cwd: string, ...args: string[]) =>
        execFileSync('git', args, {
            cwd,
            encoding: 'utf8',
            stdio: 'pipe',
            env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
        })
            .toString()
            .trim();

    type Scenario = {
        origin: string;
        builtSha: string;
        clone: () => string;
        run: (dir: string, version: string) => string;
    };

    // A bare origin on `develop` holding the built commit, and clones of it that run the step the way the job does:
    // checked out at the built commit, with the bumped files in the tree.
    const withOrigin = (check: (scenario: Scenario) => void) => {
        const base = fs.mkdtempSync(path.join(os.tmpdir(), 'bump-step-'));
        try {
            const origin = path.join(base, 'origin.git');
            const seed = path.join(base, 'seed');
            fs.mkdirSync(seed);
            git(base, 'init', '--bare', '--initial-branch=develop', origin);
            git(seed, 'init', '--initial-branch=develop');
            git(seed, 'config', 'user.email', 'seed@example.com');
            git(seed, 'config', 'user.name', 'Seed');
            fs.mkdirSync(path.join(seed, 'docs'));
            for (const file of BUMP_FILES) {
                fs.writeFileSync(
                    path.join(seed, file),
                    file === 'package.json' ? '{"version":"1.0.0"}\n' : 'docs 1.0.0\n',
                );
            }
            git(seed, 'add', '.');
            git(seed, 'commit', '-m', 'Earlier work');
            fs.writeFileSync(path.join(seed, 'notes.txt'), 'the built commit\n');
            git(seed, 'add', '.');
            git(seed, 'commit', '-m', 'The built commit');
            git(seed, 'remote', 'add', 'origin', `file://${origin}`);
            git(seed, 'push', 'origin', 'develop');
            const builtSha = git(seed, 'rev-parse', 'HEAD');

            let clones = 0;
            // Checked out at the built commit alone, as the job's checkout is.
            const clone = () => {
                const dir = path.join(base, `job-${clones++}`);
                fs.mkdirSync(dir);
                git(dir, 'init', '--quiet', '--initial-branch=develop');
                git(dir, 'remote', 'add', 'origin', `file://${origin}`);
                git(dir, 'fetch', '--quiet', '--depth=1', 'origin', builtSha);
                git(dir, 'checkout', '--quiet', 'FETCH_HEAD');
                return dir;
            };
            const run = (dir: string, version: string) => {
                for (const file of BUMP_FILES) {
                    const current = fs.readFileSync(path.join(dir, file), 'utf8');
                    fs.writeFileSync(path.join(dir, file), current.replace(/\d+\.\d+\.\d+/, version));
                }
                const output = path.join(base, `output-${clones}-${version}`);
                fs.writeFileSync(output, '');
                execFileSync('bash', ['-c', script], {
                    cwd: dir,
                    stdio: 'pipe',
                    env: {
                        PATH: process.env.PATH,
                        HOME: base,
                        GIT_CONFIG_GLOBAL: '/dev/null',
                        GITHUB_OUTPUT: output,
                        REF_NAME: 'develop',
                        BUILT_SHA: builtSha,
                        NEW_VERSION: version,
                        BUMP_TYPE: 'patch',
                        INVENTORY_SHA: 'c'.repeat(64),
                        GITHUB_RUN_ATTEMPT: '1',
                    },
                });
                return fs.readFileSync(output, 'utf8').trim();
            };
            check({ origin, builtSha, clone, run });
        } finally {
            fs.rmSync(base, { recursive: true, force: true });
        }
    };

    test('the first run commits the bump on top of the built commit and pushes it', () => {
        withOrigin(({ origin, builtSha, clone, run }) => {
            const output = run(clone(), '1.0.1');

            const tip = git(origin, 'rev-parse', 'develop');
            expect(output).toBe(`sha=${tip}`);
            expect(git(origin, 'rev-parse', 'develop^')).toBe(builtSha);
            expect(git(origin, 'log', '-1', '--format=%s', 'develop')).toBe(
                'Bump version to 1.0.1 (patch) and update documentation [skip ci]',
            );
        });
    });

    test('a re-run after the bump was pushed reuses it instead of committing again', () => {
        withOrigin(({ origin, builtSha, clone, run }) => {
            run(clone(), '1.0.1');
            const pushed = git(origin, 'rev-parse', 'develop');

            const second = clone();
            const output = run(second, '1.0.1');

            expect(output).toBe(`sha=${pushed}`);
            expect(git(origin, 'rev-parse', 'develop')).toBe(pushed);
            expect(git(origin, 'rev-list', '--count', `${builtSha}..develop`)).toBe('1');
            // Nothing was committed in the re-run's own checkout either.
            expect(git(second, 'rev-parse', 'HEAD')).toBe(builtSha);
        });
    });

    test('a branch tip that bumps to another version is not reused: the push is refused and the job stops', () => {
        withOrigin(({ origin, clone, run }) => {
            run(clone(), '1.0.1');
            const pushed = git(origin, 'rev-parse', 'develop');

            expect(() => run(clone(), '1.0.2')).toThrow();
            expect(git(origin, 'rev-parse', 'develop')).toBe(pushed);
        });
    });

    test('a branch that moved on with another commit is not reused: the push is refused and the job stops', () => {
        withOrigin(({ origin, builtSha, clone, run }) => {
            const other = path.join(path.dirname(origin), 'other');
            git(path.dirname(origin), 'clone', '--quiet', `file://${origin}`, other);
            git(other, 'config', 'user.email', 'other@example.com');
            git(other, 'config', 'user.name', 'Other');
            fs.writeFileSync(path.join(other, 'later.txt'), 'a push that landed since\n');
            git(other, 'add', '.');
            git(other, 'commit', '-m', 'A later commit');
            git(other, 'push', 'origin', 'develop');
            const moved = git(origin, 'rev-parse', 'develop');
            expect(git(origin, 'rev-parse', 'develop^')).toBe(builtSha);

            expect(() => run(clone(), '1.0.1')).toThrow();
            expect(git(origin, 'rev-parse', 'develop')).toBe(moved);
        });
    });

    test('a branch tip on the built commit itself (nothing pushed yet) is committed on, not reused', () => {
        withOrigin(({ origin, builtSha, clone, run }) => {
            expect(git(origin, 'rev-parse', 'develop')).toBe(builtSha);

            run(clone(), '1.0.1');

            expect(git(origin, 'rev-parse', 'develop')).not.toBe(builtSha);
        });
    });
});

describe('version bump type', () => {
    const script = stepNamed(build.jobs['version-bump'], 'Determine version bump type').run ?? '';

    const bumpFor = (message: string) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bump-type-'));
        try {
            const output = path.join(directory, 'output');
            fs.writeFileSync(output, '');
            execFileSync('bash', ['-c', script], {
                env: { PATH: process.env.PATH, COMMIT_MSG: message, GITHUB_OUTPUT: output },
            });
            return fs.readFileSync(output, 'utf8').trim();
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    };

    test.each([
        ['Add a thing [major]', 'BUMP_TYPE=major'],
        ['Add a thing [minor]', 'BUMP_TYPE=minor'],
        ['Add a thing [patch]', 'BUMP_TYPE=patch'],
        ['Add a thing', 'BUMP_TYPE=patch'],
        ['[major] first line wins\n\nbody mentions [minor]', 'BUMP_TYPE=major'],
    ])('%j selects %s', (message, expected) => {
        expect(bumpFor(message)).toBe(expected);
    });

    test.each([
        ['a body token does not promote the release', 'Fix a bug\n\n* Squashed: [major] rewrite'],
        ['a body [minor] does not either', 'Fix a bug\n\nNotes: [minor]'],
    ])('%s', (_label, message) => {
        expect(bumpFor(message)).toBe('BUMP_TYPE=patch');
    });
});

describe('Pages', () => {
    const pages = load('.github/workflows/pages.yml');

    test('is dispatched only — it has no push or schedule trigger', () => {
        const parsed: unknown = parse(text('.github/workflows/pages.yml'));
        if (!isPlainObject(parsed)) throw new Error('pages.yml is not a mapping');
        const triggers = isPlainObject(parsed.on) ? Object.keys(parsed.on) : null;
        expect(triggers).toEqual(['workflow_dispatch']);
    });

    test('a release dispatches the rebuild on the branch that was released', () => {
        const trigger = stepNamed(build.jobs['publish-release'], 'Trigger Pages rebuild');
        expect(trigger.if).toBe("github.ref_name == 'master' || github.ref_name == 'develop'");
        // The ref travels through the step's env, never interpolated into the script.
        expect(trigger.run).toContain('gh workflow run pages.yml --ref "$REF"');
        expect(trigger.run).not.toContain('${{');
        expect(trigger.env?.REF).toBe('${{ github.ref_name }}');
    });

    test('the build job runs on ubuntu-latest with time for two installs and two site builds', () => {
        expect(pages.jobs.build['runs-on']).toBe('ubuntu-latest');
        expect(pages.jobs.build['timeout-minutes']).toBe(30);
    });

    test('the /remote/ build resolves the newest release tag of the dispatched branch first', () => {
        const tag = stepNamed(pages.jobs.build, 'Resolve the released tag');
        expect(tag.id).toBe('remote-tag');
        const run = tag.run ?? '';
        // The whole script avoids expression interpolation — the repository name
        // travels through the step's REPO env instead, so bash never evaluates a ${{ }}.
        expect(run.startsWith('set -euo pipefail')).toBe(true);
        expect(run).not.toContain('${{');
        expect(run).toContain('"repos/$REPO/contents/package.json?ref=$BRANCH"');
        expect(tag.env?.BRANCH).toBe('${{ github.ref_name }}');
        expect(run).toContain('jq -r .version');
        // The branch's package.json version only changes in the release bump commit,
        // so the version check plus a published-release check pin the newest release.
        expect(run).toContain('[[ ! "$version" =~ ^[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.]+)?$ ]]');
        // Only the release view's stdout is discarded: gh's own stderr (auth,
        // network, rate limit, not found) stays in the log.
        expect(run).toContain('gh release view "v$version" --repo "$REPO" > /dev/null;');
        expect(run).not.toContain('2>&1');
        expect(run).toContain('::error::no published release for tag v$version');
        expect(run).toContain('re-run the release job (create-release) in build.yml');
        expect(run).toContain('exit 1');
        expect(run).toContain('tag=v$version');
        expect(run).toContain('$GITHUB_OUTPUT');
        expect(tag.env?.GH_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
        expect(tag.env?.REPO).toBe('${{ github.repository }}');
    });

    test('the remote page is checked out from the resolved release tag without persisted credentials', () => {
        const checkout = stepNamed(pages.jobs.build, 'Checkout the released code for the remote page');
        expect(checkout.uses).toMatch(SHA_PIN);
        expect(checkout.with?.ref).toBe('${{ steps.remote-tag.outputs.tag }}');
        expect(checkout.with?.path).toBe('remote-src');
        expect(checkout.with?.['persist-credentials']).toBe(false);
    });

    test('the docs checkout does not persist credentials either', () => {
        const checkout = stepNamed(pages.jobs.build, 'Checkout code');
        expect(checkout.with?.['persist-credentials']).toBe(false);
    });

    test('the site build, remote page, older pages, page guard and upload steps run in that order', () => {
        const job = pages.jobs.build;
        const order = [
            'Build site',
            'Resolve the released tag',
            'Checkout the released code for the remote page',
            'Install the remote page dependencies',
            'Build the remote page',
            'Require the remote page loader',
            'Publish the remote page from the release',
            'Add the older phone pages',
            'Require every phone page',
            'Upload Pages artifact',
        ].map((name) => indexOfStep(job, name));
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test('the remote page installs and builds inside remote-src', () => {
        const install = stepNamed(pages.jobs.build, 'Install the remote page dependencies');
        expect(install['working-directory']).toBe('remote-src');
        expect(install.run).toContain('pnpm install --frozen-lockfile');
        const remote = stepNamed(pages.jobs.build, 'Build the remote page');
        expect(remote['working-directory']).toBe('remote-src');
        expect(remote.run).toContain('pnpm build:site');
    });

    test('the job fails when the remote page loader is missing', () => {
        const guard = stepNamed(pages.jobs.build, 'Require the remote page loader');
        expect(guard.run).toContain('remote-src/dist-site/remote/index.html');
        expect(guard.run).toContain('exit 1');
    });

    test('the develop build replaces the remote tree the artifact uploads', () => {
        const publish = stepNamed(pages.jobs.build, 'Publish the remote page from the release');
        expect(publish.run).toContain('rm -rf dist-site/remote');
        expect(publish.run).toContain('cp -R remote-src/dist-site/remote dist-site/remote');
        expect(stepNamed(pages.jobs.build, 'Upload Pages artifact').with?.path).toBe('dist-site');
    });

    test('only the two site builds read GITHUB_TOKEN — the dependency installs never do', () => {
        const readers = pages.jobs.build.steps
            .filter((step) => step.env?.GITHUB_TOKEN !== undefined)
            .map((step) => step.name);
        expect(readers).toEqual(['Build site', 'Build the remote page']);
        expect(stepNamed(pages.jobs.build, 'Build site').env?.GITHUB_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
        expect(stepNamed(pages.jobs.build, 'Build the remote page').env?.GITHUB_TOKEN).toBe(
            '${{ secrets.GITHUB_TOKEN }}',
        );
        expect(stepNamed(pages.jobs.build, 'Install the remote page dependencies').env?.GITHUB_TOKEN).toBeUndefined();
    });

    describe('the phone pages of every link version', () => {
        const FILES = ['index.html', 'remote-bundle.js', 'styles.css'];
        const add = stepNamed(pages.jobs.build, 'Add the older phone pages');
        const guard = stepNamed(pages.jobs.build, 'Require every phone page');
        let directory: string;

        beforeEach(() => {
            directory = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-pages-'));
        });
        afterEach(() => fs.rmSync(directory, { recursive: true, force: true }));

        const writePage = (folder: string) => {
            fs.mkdirSync(folder, { recursive: true });
            for (const file of FILES) fs.writeFileSync(path.join(folder, file), `content of ${file}`);
        };
        const pageFolder = (version: number) => path.join(directory, 'dist-site/remote', `v${version}`);

        const run = (step: Step, env: Record<string, string> = {}) =>
            spawnSync('bash', ['-c', step.run ?? ''], {
                cwd: directory,
                encoding: 'utf8',
                env: { PATH: process.env.PATH ?? '', ...env },
            });

        // `gh release download v1.16.5 …` copies a zip built here to the path after
        // --output; any other command, tag or asset fails like a missing release.
        const addPages = ({ sha256, download = 'ok' }: { sha256?: string; download?: string } = {}) => {
            const bin = path.join(directory, 'bin');
            fs.mkdirSync(bin);
            fs.writeFileSync(
                path.join(bin, 'gh'),
                [
                    '#!/bin/sh',
                    '[ "$STUB_DOWNLOAD" = ok ] || { echo "release not found" >&2; exit 1; }',
                    '[ "$1 $2 $3 $4 $5 $6 $7 $8" = "release download v1.16.5 --repo owner/repo --pattern remote-page-v2.zip --output" ] || exit 64',
                    'cp "$STUB_ZIP" "$9"',
                ].join('\n'),
                { mode: 0o755 },
            );
            const source = path.join(directory, 'source');
            writePage(source);
            const zip = path.join(directory, 'page.zip');
            execFileSync('zip', ['-q', zip, ...FILES], { cwd: source });
            fs.mkdirSync(path.join(directory, 'dist-site/remote'), { recursive: true });
            return run(add, {
                PATH: `${bin}:${process.env.PATH ?? ''}`,
                RUNNER_TEMP: directory,
                REPO: 'owner/repo',
                V2_SHA256: sha256 ?? createHash('sha256').update(fs.readFileSync(zip)).digest('hex'),
                STUB_ZIP: zip,
                STUB_DOWNLOAD: download,
            });
        };

        test('the version 2 page is unpacked from its release', () => {
            expect(addPages().status).toBe(0);
            expect(fs.readdirSync(pageFolder(2)).sort()).toEqual(FILES);
        });

        test('a page with another checksum stops the job and is not unpacked', () => {
            const result = addPages({ sha256: '0'.repeat(64) });
            expect(result.status).toBe(1);
            expect(result.stdout).toContain('does not match its expected checksum');
            expect(fs.existsSync(pageFolder(2))).toBe(false);
        });

        test('a failed download stops the job', () => {
            const result = addPages({ download: 'fail' });
            expect(result.status).not.toBe(0);
            expect(result.stderr).toContain('release not found');
            expect(fs.existsSync(pageFolder(2))).toBe(false);
        });

        test('the checksum is fixed in the workflow and the scripts hold no expression', () => {
            expect(add.env?.V2_SHA256).toMatch(/^[0-9a-f]{64}$/);
            expect(add.env?.GH_TOKEN).toBe('${{ secrets.GITHUB_TOKEN }}');
            expect(add.env?.REPO).toBe('${{ github.repository }}');
            expect(`${add.run}${guard.run}`).not.toContain('${{');
        });

        // Link version 1 has no page of its own: no released build opens /remote/v1/.
        const versions = Array.from({ length: LINK_VERSION - 1 }, (_, index) => index + 2);

        test('the guard passes when every page is complete', () => {
            for (const version of versions) writePage(pageFolder(version));
            expect(run(guard).status).toBe(0);
        });

        test.each(versions.flatMap((version) => FILES.map((file) => ({ version, file }))))(
            'the guard stops the job when v$version has no $file',
            ({ version, file }) => {
                for (const other of versions) writePage(pageFolder(other));
                fs.rmSync(path.join(pageFolder(version), file));
                const result = run(guard);
                expect(result.status).toBe(1);
                expect(result.stdout).toContain(`dist-site/remote/v${version}/${file} is missing or empty`);
            },
        );
    });

    describe('the released tag script runs', () => {
        const script = stepNamed(pages.jobs.build, 'Resolve the released tag').run ?? '';

        interface TagResolution {
            status: number;
            stderr: string;
            output: string;
        }

        // Runs the step's script with a stub gh executable placed first on PATH:
        // `gh api …` answers with STUB_VERSION's package.json body (or fails when
        // STUB_API_FAIL is 1), `gh release view <tag> …` succeeds only for the tag
        // named in STUB_RELEASE. jq comes from the real PATH, like on the CI runners.
        const resolveWith = (stub: Record<string, string>): TagResolution => {
            const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-tag-'));
            try {
                const bin = path.join(directory, 'bin');
                fs.mkdirSync(bin);
                const gh = path.join(bin, 'gh');
                fs.writeFileSync(
                    gh,
                    [
                        '#!/bin/sh',
                        'case "$1" in',
                        '    api)',
                        '        [ "$STUB_API_FAIL" = 1 ] && exit 1',
                        '        case "$2" in *"?ref=$BRANCH") ;; *) echo "wrong ref: $2" >&2; exit 65 ;; esac',
                        '        printf \'{"version":"%s"}\\n\' "$STUB_VERSION"',
                        '        ;;',
                        '    release)',
                        '        if [ "$3" = "$STUB_RELEASE" ]; then exit 0; fi',
                        '        echo "release not found" >&2',
                        '        exit 1',
                        '        ;;',
                        '    *)',
                        '        echo "unexpected gh command: $1" >&2',
                        '        exit 64',
                        '        ;;',
                        'esac',
                    ].join('\n'),
                );
                fs.chmodSync(gh, 0o755);
                const output = path.join(directory, 'github-output');
                fs.writeFileSync(output, '');
                const read = () => fs.readFileSync(output, 'utf8').trim();
                try {
                    execFileSync('bash', ['-c', script], {
                        cwd: directory,
                        encoding: 'utf8',
                        stdio: 'pipe',
                        env: {
                            PATH: `${bin}:${process.env.PATH ?? ''}`,
                            GITHUB_OUTPUT: output,
                            REPO: 'owner/repo',
                            BRANCH: 'master',
                            GH_TOKEN: 'stub-token',
                            ...stub,
                        },
                    });
                    return { status: 0, stderr: '', output: read() };
                } catch (error: unknown) {
                    if (
                        !isPlainObject(error) ||
                        typeof error.status !== 'number' ||
                        typeof error.stdout !== 'string' ||
                        typeof error.stderr !== 'string'
                    ) {
                        throw error;
                    }
                    return { status: error.status, stderr: error.stderr, output: read() };
                }
            } finally {
                fs.rmSync(directory, { recursive: true, force: true });
            }
        };

        test('a published beta version resolves to its release tag', () => {
            const result = resolveWith({ STUB_VERSION: '1.15.0-beta.1', STUB_RELEASE: 'v1.15.0-beta.1' });
            expect(result.status).toBe(0);
            expect(result.output).toBe('tag=v1.15.0-beta.1');
        });

        test('fails when develop has no published release, keeping the gh error on stderr', () => {
            const result = resolveWith({ STUB_VERSION: '1.15.0-beta.1' });
            expect(result.status).not.toBe(0);
            expect(result.output).toBe('');
            expect(result.stderr).toContain('release not found');
        });

        test('fails on a version that is not x.y.z with an optional suffix', () => {
            // STUB_RELEASE matches the tag a broken script would resolve, so the
            // test fails if the version check is ever dropped.
            const result = resolveWith({ STUB_VERSION: '1.2', STUB_RELEASE: 'v1.2' });
            expect(result.status).not.toBe(0);
            expect(result.output).toBe('');
        });

        test('fails on a version carrying an embedded newline', () => {
            const result = resolveWith({ STUB_VERSION: '1.2.3\nbad', STUB_RELEASE: 'v1.2.3\nbad' });
            expect(result.status).not.toBe(0);
            expect(result.output).toBe('');
        });

        test('fails when the GitHub API call fails', () => {
            const result = resolveWith({
                STUB_VERSION: '1.15.0-beta.1',
                STUB_RELEASE: 'v1.15.0-beta.1',
                STUB_API_FAIL: '1',
            });
            expect(result.status).not.toBe(0);
            expect(result.output).toBe('');
        });
    });
});

describe('test workflow', () => {
    const noticesStep = () => stepNamed(testWorkflow.jobs.test, 'Verify third-party notices are up to date');

    const runNoticesStep = ({ diffStatus, turboStatus }: { diffStatus: number; turboStatus: number }) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'notices-integrity-'));
        try {
            const bin = path.join(directory, 'bin');
            fs.mkdirSync(bin);
            const pnpm = path.join(bin, 'pnpm');
            const git = path.join(bin, 'git');
            fs.writeFileSync(pnpm, '#!/bin/sh\necho turbo-integrity-output\nexit "$TURBO_STATUS"\n');
            fs.writeFileSync(
                git,
                [
                    '#!/bin/sh',
                    'if [ "$2" = "--quiet" ]; then exit "$DIFF_STATUS"; fi',
                    'echo THIRD_PARTY_NOTICES.txt',
                    'exit 0',
                    '',
                ].join('\n'),
            );
            fs.chmodSync(pnpm, 0o755);
            fs.chmodSync(git, 0o755);

            const result = spawnSync('bash', ['-c', noticesStep().run ?? ''], {
                cwd: directory,
                encoding: 'utf8',
                env: {
                    ...process.env,
                    PATH: `${bin}:${process.env.PATH ?? ''}`,
                    DIFF_STATUS: String(diffStatus),
                    TURBO_STATUS: String(turboStatus),
                },
            });
            return { status: result.status, stderr: result.stderr, stdout: result.stdout };
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    };

    test('checks that the committed third-party notices are up to date', () => {
        const step = noticesStep();
        expect(step.run).toContain('pnpm run turbo run verify:notices-generated');
        expect(step.run).toContain('git diff --quiet -- src/assets/THIRD_PARTY_NOTICES.txt');
    });

    test('runs the uncached lexicon integrity task through Turbo', () => {
        const step = stepNamed(testWorkflow.jobs.test, 'Verify lexicon asset is up to date');
        expect(step.run).toBe('pnpm run turbo run verify:lexicon-generated');
    });

    test('tells a contributor with stale notices how to fix them', () => {
        const step = noticesStep();
        expect(step.run).toMatch(/::error::.*pnpm build:notices.*src\/assets\/THIRD_PARTY_NOTICES\.txt/);
        expect(step.run).toContain('exit "$VERIFY_STATUS"');
    });

    test('annotates only confirmed generated-notices drift', () => {
        const result = runNoticesStep({ turboStatus: 42, diffStatus: 1 });
        expect(result.status).toBe(42);
        expect(result.stdout).toContain('turbo-integrity-output');
        expect(result.stdout).toContain(
            "::error::The third-party notices are out of date: run 'pnpm build:notices' and commit src/assets/THIRD_PARTY_NOTICES.txt",
        );
        expect(result.stdout).toContain('THIRD_PARTY_NOTICES.txt');
    });

    test('keeps a successful integrity result successful without entering the drift diagnostic', () => {
        const result = runNoticesStep({ turboStatus: 0, diffStatus: 1 });
        expect(result.status).toBe(0);
        expect(result.stdout).toContain('turbo-integrity-output');
        expect(result.stdout).not.toContain('The third-party notices are out of date');
    });

    test('retains a generator failure without a drift annotation when notices are unchanged', () => {
        const result = runNoticesStep({ turboStatus: 42, diffStatus: 0 });
        expect(result.status).toBe(42);
        expect(result.stdout).toContain('turbo-integrity-output');
        expect(result.stdout).not.toContain('The third-party notices are out of date');
    });

    test('retains a generator failure without a drift annotation when Git diff errors', () => {
        const result = runNoticesStep({ turboStatus: 42, diffStatus: 128 });
        expect(result.status).toBe(42);
        expect(result.stdout).toContain('turbo-integrity-output');
        expect(result.stdout).not.toContain('The third-party notices are out of date');
    });

    test('points at pnpm-workspace.yaml for the audit exceptions that live there', () => {
        const workspace: unknown = parse(text('pnpm-workspace.yaml'));
        expect(text('.github/workflows/test.yml')).toContain('`audit.ignore` in pnpm-workspace.yaml');
        expect(workspace).toHaveProperty('audit.ignore');
        expect(workspace).not.toHaveProperty('auditConfig');
    });
});

describe('CLI build Node version', () => {
    test('both CLI build jobs pin the Node whose LICENSE the notices vendor', () => {
        const { NODE_LICENSE_VERSION } =
            require('../scripts/build-notices') as typeof import('../scripts/build-notices');
        const pinned = (job: Job, name: string) => stepNamed(job, name).with?.['node-version'];
        expect(pinned(desktopAction, 'Setup Node.js 26 for CLI builds')).toBe(NODE_LICENSE_VERSION);
        expect(pinned(build.jobs['build-cli-arm'], 'Setup Node.js 26 for CLI build')).toBe(NODE_LICENSE_VERSION);
    });
});
