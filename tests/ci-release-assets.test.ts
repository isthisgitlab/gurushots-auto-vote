import { createHash } from 'node:crypto';
import { z } from 'zod';

const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
const os = jest.requireActual<typeof import('node:os')>('node:os');
const path = jest.requireActual<typeof import('node:path')>('node:path');
const { spawnSync } = jest.requireActual<typeof import('node:child_process')>('node:child_process');

const releaseScript = path.join(__dirname, '../.github/scripts/release-assets.sh');
const source = 'a'.repeat(40);
const bump = 'b'.repeat(40);
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const tag = 'v1.2.3';
const macNotice = '> macOS downloads are pending. <!-- macos-pending -->';
const attestNotice = '> Build attestations are pending. <!-- attestation-pending -->';
const apk = `GuruShotsAutoVote-${tag}.apk`;
const macNames = [
    `GuruShotsAutoVote-${tag}-arm64.dmg`,
    `GuruShotsAutoVote-${tag}-arm64.app.zip`,
    `GuruShotsAutoVote-${tag}-arm64-lite.dmg`,
    `GuruShotsAutoVote-${tag}-arm64-lite.app.zip`,
    `gurucli-${tag}-mac`,
    `gurucli-${tag}-mac-lite`,
    'latest-mac.yml',
    'lite-mac.yml',
];

const githubFixture = z.object({
    release: z.object({
        id: z.number(),
        tag_name: z.string(),
        target_commitish: z.string(),
        draft: z.boolean(),
        prerelease: z.boolean(),
        name: z.string(),
        body: z.string(),
        assets: z.array(z.object({ id: z.number(), name: z.string(), state: z.string(), digest: z.string() })),
    }),
    latest: z.string(),
    digest: z.string(),
    downloaded: z.record(z.string(), z.string()),
    commands: z.array(z.string()),
});
type GitHub = z.infer<typeof githubFixture>;

const githubCli = `#!/usr/bin/env node
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const args = process.argv.slice(2);
const state = JSON.parse(fs.readFileSync(process.env.RELEASE_FIXTURE, 'utf8'));
const rel = state.release;
const save = () => fs.writeFileSync(process.env.RELEASE_FIXTURE, JSON.stringify(state));
const print = (value) => process.stdout.write(JSON.stringify(value));
const flag = (name) => args[args.indexOf(name) + 1];
state.commands.push(args.join(' '));
save();

if (args[0] === 'api') {
    const url = args[1];
    if (url.endsWith('/releases/latest')) {
        process.stdout.write(state.latest);
    } else if (url.includes('/git/ref/tags/')) {
        print({ object: { type: 'commit', sha: rel.target_commitish } });
    } else if (url.includes('/commits/')) {
        print({ parents: [{ sha: '${source}' }], commit: { message:
            'Version bump\\n\\nRelease inventory SHA-256: ' + state.digest + '\\n\\nRelease build run attempt: 2\\n' } });
    } else if (url.includes('/releases/assets/')) {
        rel.assets = rel.assets.filter((asset) => asset.id !== Number(url.split('/').pop()));
        save();
    } else if (args.includes('PATCH')) {
        for (let i = 0; i < args.length; i++) {
            if (args[i] !== '-f' && args[i] !== '-F') continue;
            const [key, ...parts] = args[i + 1].split('=');
            const value = parts.join('=');
            rel[key] = args[i] === '-F' ? JSON.parse(value) : value;
        }
        if (rel.make_latest === 'true') state.latest = rel.tag_name;
        save();
    } else {
        print(rel);
    }
} else if (args[1] === 'view') {
    print({ databaseId: rel.id, isDraft: rel.draft, targetCommitish: rel.target_commitish });
} else if (args[1] === 'download') {
    const dir = args.includes('--dir') ? flag('--dir') : '.';
    fs.mkdirSync(dir, { recursive: true });
    args.forEach((value, i) => {
        if (value === '--pattern') fs.writeFileSync(path.join(dir, args[i + 1]), state.downloaded[args[i + 1]]);
    });
} else if (args[1] === 'upload') {
    const name = path.basename(args[3]);
    const id = Math.max(0, ...rel.assets.map((asset) => asset.id)) + 1;
    const stopped = name === process.env.FAIL_UPLOAD_NAME;
    const digest = createHash('sha256').update(fs.readFileSync(args[3])).digest('hex');
    rel.assets.push({ id, name, state: stopped ? 'starter' : 'uploaded', digest: 'sha256:' + digest });
    save();
    if (stopped) process.exitCode = 1;
} else if (args[0] === 'attestation') {
    const predicate = JSON.parse(fs.readFileSync(flag('--bundle'), 'utf8'));
    print([{ verificationResult: { statement: { predicate } } }]);
} else {
    process.exitCode = 1;
}
`;

describe('release asset publication and recovery', () => {
    let workspace: string;
    let fixture: string;
    let output: string;
    let state: GitHub;
    let inventory: string;

    const save = () => fs.writeFileSync(fixture, JSON.stringify(state));
    const load = () => {
        const fixtureData: unknown = JSON.parse(fs.readFileSync(fixture, 'utf8'));
        return githubFixture.parse(fixtureData);
    };
    const execute = (command: string[], env: Record<string, string> = {}) =>
        spawnSync('bash', [releaseScript, ...command], {
            cwd: workspace,
            encoding: 'utf8',
            env: {
                ...process.env,
                PATH: `${workspace}:${process.env.PATH}`,
                RELEASE_FIXTURE: fixture,
                GITHUB_REPOSITORY: 'owner/repo',
                GITHUB_SERVER_URL: 'https://github.com',
                GITHUB_SHA: 'c'.repeat(40),
                GITHUB_RUN_ID: '88',
                GITHUB_RUN_ATTEMPT: '1',
                GITHUB_REF: 'refs/heads/master',
                GITHUB_OUTPUT: output,
                GITHUB_STEP_SUMMARY: output,
                TAG: tag,
                RELEASE_ID: '47',
                BUMP_SHA: bump,
                MAC_PENDING: 'false',
                ATTEST_PENDING: 'true',
                RELEASE_PRERELEASE: 'true',
                RELEASE_LATEST: 'false',
                ATTEST_SIGNATURE: sha256(inventory),
                ...env,
            },
        });

    const assertSuccess = (run: ReturnType<typeof execute>) => {
        expect(run.stderr).toBe('');
        expect(run.status).toBe(0);
    };

    beforeEach(() => {
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'release-assets-'));
        fixture = path.join(workspace, 'state.json');
        output = path.join(workspace, 'outputs');
        inventory = JSON.stringify({
            source,
            run: '42',
            assets: [{ name: apk, sha256: sha256('apk'), subject: true }],
        });
        state = {
            release: {
                id: 47,
                tag_name: tag,
                target_commitish: bump,
                draft: false,
                prerelease: true,
                name: `Release ${tag}`,
                body: `Original notes\n${attestNotice}`,
                assets: [
                    { id: 1, name: apk, state: 'uploaded', digest: `sha256:${sha256('apk')}` },
                    { id: 2, name: 'release-inventory.json', state: 'uploaded', digest: `sha256:${sha256(inventory)}` },
                ],
            },
            latest: 'v1.2.2',
            digest: sha256(inventory),
            downloaded: { [apk]: 'apk', 'release-inventory.json': inventory },
            commands: [],
        };
        fs.writeFileSync(path.join(workspace, 'gh'), githubCli, { mode: 0o700 });
        save();
    });

    afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }));

    it('records all required release files and rejects an incomplete selected artifact set', () => {
        const selected = path.join(workspace, 'selected');
        fs.mkdirSync(selected);
        const appName = `GuruShotsAutoVote-${tag}`;
        for (const name of [
            `${appName}-x64.exe`,
            `${appName}-x64-lite.exe`,
            `${appName}-x86_64.AppImage`,
            `${appName}-x86_64-lite.AppImage`,
            `${appName}-arm64.AppImage`,
            `${appName}-arm64-lite.AppImage`,
            `gurucli-${tag}-linux`,
            `gurucli-${tag}-linux-lite`,
            `gurucli-${tag}-linux-arm`,
            `gurucli-${tag}-linux-arm-lite`,
            `${appName}-lite.apk`,
            apk,
            'latest-linux.yml',
            'lite-linux.yml',
            'latest-linux-arm64.yml',
            'lite-linux-arm64.yml',
            'remote-page-v3.zip',
            'remote-page-v3.zip.sha256',
            'THIRD_PARTY_NOTICES.txt',
        ]) {
            fs.writeFileSync(path.join(selected, name), name);
        }
        const env = { RELEASE_FILES: 'selected/*', MAC_PENDING: 'true' };
        assertSuccess(execute(['inventory'], env));
        const generated: unknown = JSON.parse(fs.readFileSync(path.join(workspace, 'release-inventory.json'), 'utf8'));
        expect(generated).toMatchObject({
            run: '88',
            assets: expect.arrayContaining([
                { name: apk, sha256: sha256(apk), subject: true },
                { name: 'latest-linux.yml', sha256: sha256('latest-linux.yml'), subject: false },
            ]),
        });
        expect(execute(['inventory'], { ...env, MAC_PENDING: 'false' }).stderr).toContain(macNames[0]);
        const master = { ...env, REQUIRE_BOOKMARKLET: 'true' };
        expect(execute(['inventory'], master).stderr).toContain('bookmarklet-archive.json');
        fs.writeFileSync(path.join(selected, 'bookmarklet-archive.json'), 'bookmarklet');
        expect(execute(['inventory'], master).stderr).toContain('bookmarklet-model.tar.gz');
        fs.writeFileSync(path.join(selected, 'bookmarklet-model.tar.gz'), 'model');
        assertSuccess(execute(['inventory'], master));
        fs.unlinkSync(path.join(selected, apk));
        expect(execute(['inventory'], env).stderr).toContain(apk);
    });

    it('reuses verified draft files, removes an incomplete upload, and keeps Latest when publishing a partial release', () => {
        state.release.draft = true;
        state.release.assets[0].state = 'starter';
        save();
        fs.writeFileSync(path.join(workspace, 'release-inventory.json'), inventory);
        assertSuccess(execute(['prepare-draft']));
        state = load();
        expect(state.release.assets.map(({ name }) => name)).toEqual(['release-inventory.json']);
        expect(execute(['publish-draft']).stderr).toContain('do not match the release inventory');
        expect(load().release.draft).toBe(true);

        state.release.assets.push({ id: 3, name: apk, state: 'uploaded', digest: `sha256:${sha256('apk')}` });
        save();
        assertSuccess(execute(['publish-draft']));
        expect(load()).toMatchObject({ latest: 'v1.2.2', release: { draft: false, prerelease: true } });
        expect(fs.readFileSync(output, 'utf8')).toContain(`--ref master -f tag=${tag}`);
    });

    it('uses the tag-bound files and original run to complete attestation after CI artifacts expire', () => {
        assertSuccess(execute(['prepare-repair-attestations']));
        const predicate = path.join(workspace, 'original-predicate.json');
        expect(fs.readFileSync(predicate, 'utf8')).toContain('/actions/runs/42/attempts/2');
        expect(fs.readFileSync(predicate, 'utf8')).toContain(source);
        assertSuccess(execute(['verify-repair-attestations', 'original', predicate]));
        expect(fs.readFileSync(output, 'utf8')).toContain(`inventory-sha=${sha256(inventory)}`);
        assertSuccess(execute(['complete-release']));
        expect(load()).toMatchObject({
            latest: tag,
            release: { prerelease: false, name: `Release ${tag}`, body: 'Original notes' },
        });

        assertSuccess(execute(['existing']));
        expect(fs.readFileSync(output, 'utf8')).toContain('published=true');
        expect(load().commands.filter((command) => command.includes('PATCH'))).toHaveLength(1);
    });

    it('leaves release metadata alone if the downloaded file fails its original digest', () => {
        state.downloaded[apk] = 'different bytes';
        save();
        expect(execute(['prepare-repair-attestations']).stderr).toContain('Checksum mismatch');
        expect(load().release).toEqual(state.release);
        expect(load().commands.some((command) => command.includes('PATCH'))).toBe(false);
    });

    it('recovers interrupted macOS uploads and keeps a newer stable release as Latest', () => {
        state.release.body = `Original notes\n${macNotice}`;
        state.latest = 'v1.10.0';
        save();
        const createFiles = () => {
            fs.mkdirSync(path.join(workspace, 'mac-artifact'), { recursive: true });
            for (const name of macNames) fs.writeFileSync(path.join(workspace, 'mac-artifact', name), name);
        };
        createFiles();
        const mac = macNames.map((name) => ({ name, sha256: sha256(name) }));
        const env = {
            MAC_PENDING: 'true',
            ATTEST_PENDING: 'false',
            MAC_SIGNATURE: sha256(`${JSON.stringify(mac)}\n`),
        };
        expect(execute(['complete-release'], { ...env, FAIL_UPLOAD_NAME: macNames[1] }).status).toBe(1);
        expect(load().release.prerelease).toBe(true);
        expect(load().release.assets).toEqual(expect.arrayContaining([expect.objectContaining({ state: 'starter' })]));
        fs.rmSync(path.join(workspace, 'mac-release'), { recursive: true });
        createFiles();
        assertSuccess(execute(['complete-release'], env));
        expect(load()).toMatchObject({ latest: 'v1.10.0', release: { prerelease: false, body: 'Original notes' } });
        expect(load().release.assets.filter(({ name }) => macNames.includes(name))).toHaveLength(macNames.length);
        expect(load().commands.filter((command) => command.includes(`mac-release/${macNames[0]}`))).toHaveLength(1);
    });

    it('clears pending attestation on a develop beta without making it stable', () => {
        state.release.tag_name = 'v1.3.0-beta.2';
        state.release.name = 'Pre-Release v1.3.0-beta.2';
        save();
        assertSuccess(execute(['complete-release'], { TAG: state.release.tag_name }));
        expect(load()).toMatchObject({
            latest: 'v1.2.2',
            release: { prerelease: true, name: 'Pre-Release v1.3.0-beta.2', body: 'Original notes' },
        });
    });
});
