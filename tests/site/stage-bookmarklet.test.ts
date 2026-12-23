jest.unmock('fs');
jest.unmock('path');
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildBookmarkletSite } from '../../scripts/build-site/bookmarklet';
import {
    main,
    manifest,
    runCli,
    stageBookmarklet,
    verifyDeployedLoaders,
    verifyRelease,
} from '../../scripts/build-site/stage-bookmarklet';

let root: string;
const release = (version: string): string => {
    const dir = path.join(root, version);
    const dist = path.join(dir, 'dist');
    const site = path.join(dir, 'dist-site');
    fs.mkdirSync(dist, { recursive: true });
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }));
    for (const name of [
        'bookmarkletLoader-bundle.js',
        'bookmarkletPanel-bundle.js',
        'bookmarkletControl-bundle.js',
        'styles.css',
        'THIRD_PARTY_NOTICES.txt',
    ])
        fs.writeFileSync(path.join(dist, name), `${version} ${name}`);
    for (const name of ['LICENSE', 'NOTICE']) fs.writeFileSync(path.join(dir, name), `${version} ${name}`);
    for (const name of ['privacy.html', 'privacy.lv.html'])
        fs.writeFileSync(path.join(site, name), `${version} ${name}`);
    buildBookmarkletSite(site, dist, dir, version);
    return dir;
};
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-bookmarklet-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

test('keeps content-addressed model files for both staged releases', () => {
    const current = release('2.0.0');
    const previous = release('1.0.0');
    const model = 'a'.repeat(64);
    for (const [dir, version] of [
        [current, '2.0.0'],
        [previous, '1.0.0'],
    ]) {
        const source = path.join(dir, 'out', 'bookmarklet-model');
        fs.mkdirSync(path.join(source, model), { recursive: true });
        fs.writeFileSync(path.join(source, 'current.json'), JSON.stringify({ directory: `model/${model}/` }));
        fs.writeFileSync(path.join(source, model, 'fixture-model'), version);
        buildBookmarkletSite(path.join(dir, 'dist-site'), path.join(dir, 'dist'), dir, version);
    }
    const output = path.join(root, 'pages');
    stageBookmarklet(current, previous, output);
    for (const version of ['2.0.0', '1.0.0']) {
        expect(
            fs.readFileSync(path.join(output, 'bookmarklet', version, 'model', model, 'fixture-model'), 'utf8'),
        ).toBe(version);
    }
});

test.each(['master', 'develop'])(
    'stages the master release on a %s dispatch and preserves the previous loader and notices',
    (branch) => {
        const current = release('2.0.0');
        const previous = release('1.0.0');
        const out = path.join(root, branch);
        fs.mkdirSync(path.join(out, 'bookmarklet'), { recursive: true });
        fs.writeFileSync(path.join(out, 'bookmarklet', 'stale'), 'stale');
        fs.mkdirSync(path.join(out, 'remote', 'v3'), { recursive: true });
        fs.writeFileSync(path.join(out, 'remote', 'v3', 'index.html'), 'phone');
        stageBookmarklet(current, previous, out);
        expect(fs.existsSync(path.join(out, 'bookmarklet', 'stale'))).toBe(false);
        expect(fs.readFileSync(path.join(out, 'bookmarklet', '1.0.0', 'loader.js'), 'utf8')).toBe(
            '1.0.0 bookmarkletLoader-bundle.js',
        );
        expect(fs.readFileSync(path.join(out, 'bookmarklet', '1.0.0', 'remote', 'index.html'), 'utf8')).toContain(
            'bookmarkletPanel-bundle.js',
        );
        expect(fs.readFileSync(path.join(out, 'bookmarklet', '1.0.0', 'THIRD_PARTY_NOTICES.txt'), 'utf8')).toBe(
            '1.0.0 THIRD_PARTY_NOTICES.txt',
        );
        expect(fs.readFileSync(path.join(out, 'bookmarklet', '1.0.0', 'THIRD_PARTY_NOTICES-control.txt'), 'utf8')).toBe(
            '1.0.0 THIRD_PARTY_NOTICES.txt',
        );
        expect(fs.readFileSync(path.join(out, 'privacy.lv.html'), 'utf8')).toBe('2.0.0 privacy.lv.html');
        expect(fs.readFileSync(path.join(out, 'remote', 'v3', 'index.html'), 'utf8')).toBe('phone');
    },
);

test('accepts a first release and rejects a mismatched or incomplete release', () => {
    const current = release('2.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    stageBookmarklet(current, null, out);
    fs.writeFileSync(path.join(current, 'dist-site', 'bookmarklet', '2.0.0', 'loader.js'), 'changed');
    expect(() => stageBookmarklet(current, null, out)).toThrow('Installer digest mismatch');
    const previous = release('1.0.0');
    fs.unlinkSync(path.join(previous, 'dist-site', 'bookmarklet', 'remote', 'THIRD_PARTY_NOTICES.txt'));
    expect(() => stageBookmarklet(previous, null, out)).toThrow();
});

test('rejects a previous loader whose bytes do not match its installer', () => {
    const current = release('2.0.0');
    const previous = release('1.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(previous, 'dist-site', 'bookmarklet', '1.0.0', 'loader.js'), 'changed');
    expect(() => stageBookmarklet(current, previous, out)).toThrow('Installer digest mismatch');
});

test('rejects a broken installer link or frame script even when expected text remains', () => {
    const current = release('2.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    const tree = path.join(current, 'dist-site', 'bookmarklet');
    const installer = path.join(tree, 'index.html');
    const original = fs.readFileSync(installer, 'utf8');
    fs.writeFileSync(installer, original.replace('s.integrity=', 's.badIntegrity='));
    expect(() => stageBookmarklet(current, null, out)).toThrow('Installer digest mismatch');
    fs.writeFileSync(installer, original);
    const frame = path.join(tree, 'remote', 'index.html');
    fs.writeFileSync(
        frame,
        fs
            .readFileSync(frame, 'utf8')
            .replace(
                '<script defer src="bookmarkletPanel-bundle.js"></script>',
                '<meta name="bundle" content="bookmarkletPanel-bundle.js">',
            ),
    );
    expect(() => stageBookmarklet(current, null, out)).toThrow('Invalid remote document');
});

test('checks deployed current and previous loader bytes and fails closed', async () => {
    const current = release('2.0.0');
    const previous = release('1.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    stageBookmarklet(current, previous, out);
    const request: typeof fetch = async (input) => {
        const version = String(input).includes('/2.0.0/') ? '2.0.0' : '1.0.0';
        return new Response(`${version} bookmarkletLoader-bundle.js`, { status: 200 });
    };
    await expect(verifyDeployedLoaders(current, previous, out, request)).resolves.toBeUndefined();
    const absent: typeof fetch = async () => new Response(null, { status: 404 });
    await expect(verifyDeployedLoaders(current, previous, out, absent)).resolves.toBeUndefined();
    const changed: typeof fetch = async () => new Response('changed', { status: 200 });
    await expect(verifyDeployedLoaders(current, previous, out, changed)).rejects.toThrow('Deployed loader mismatch');
    const failure: typeof fetch = async () => new Response(null, { status: 503 });
    await expect(verifyDeployedLoaders(current, previous, out, failure)).rejects.toThrow('HTTP 503');
    const network: typeof fetch = async () => {
        throw new Error('network error');
    };
    await expect(verifyDeployedLoaders(current, previous, out, network)).rejects.toThrow('network error');
});

test('rejects invalid versions, non-files, symlinks, and retained collisions', () => {
    const current = release('2.0.0');
    const previous = release('1.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    expect(() => stageBookmarklet(current, current, out)).toThrow('Retained version equals current version');
    const collision = path.join(current, 'dist-site', 'bookmarklet', '1.0.0');
    fs.mkdirSync(collision);
    fs.writeFileSync(path.join(collision, 'loader.js'), 'collision');
    expect(() => stageBookmarklet(current, previous, out)).toThrow('Retained file collision');
    fs.rmSync(collision, { recursive: true });
    const link = path.join(current, 'dist-site', 'bookmarklet', 'extra');
    fs.symlinkSync('LICENSE', link);
    expect(() => manifest(path.dirname(link))).toThrow('Unsupported site entry');
    fs.unlinkSync(link);
    for (const relative of ['LICENSE', 'remote/styles.css']) {
        const target = path.join(current, 'dist-site', 'bookmarklet', relative);
        const data = fs.readFileSync(target);
        fs.unlinkSync(target);
        fs.mkdirSync(target);
        expect(() => verifyRelease(current)).toThrow('Missing');
        fs.rmdirSync(target);
        fs.writeFileSync(target, data);
    }
    fs.writeFileSync(path.join(current, 'package.json'), '{"version":"../bad"}');
    expect(() => verifyRelease(current)).toThrow('Invalid release version');
});

test('rejects a collision with a retained version asset', () => {
    const current = release('2.0.0');
    const previous = release('1.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    for (const releaseRoot of [current, previous]) {
        const dir = path.join(releaseRoot, 'dist-site', 'bookmarklet', '1.0.0', 'model');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'asset'), 'fixture');
    }
    expect(() => stageBookmarklet(current, previous, out)).toThrow('Retained file collision: 1.0.0/model/asset');
});

test('rejects malformed or hidden links and invalid frame scripts', () => {
    const current = release('2.0.0');
    const tree = path.join(current, 'dist-site', 'bookmarklet');
    const installer = path.join(tree, 'index.html');
    const original = fs.readFileSync(installer, 'utf8');
    for (const html of [
        'none',
        `<!-- bad -->${original}`,
        original.replace('<body>', '<body><template>'),
        original.replace('</footer>', '<a href="javascript:bad">bad</a></footer>'),
    ]) {
        fs.writeFileSync(installer, html);
        expect(() => verifyRelease(current)).toThrow('Installer digest mismatch');
    }
    fs.writeFileSync(installer, original);
    const frame = path.join(tree, 'remote', 'index.html');
    const page = fs.readFileSync(frame, 'utf8');
    for (const html of [
        `<!-- bad -->${page}`,
        page.replace('id="root"', 'id="wrong"'),
        page.replace('<script defer', '<script async'),
        page.replace('</body>', '<script src="other.js"></script></body>'),
        page.replace('</body>', '<script broken</body>'),
        page
            .replace('<script defer src="bookmarkletPanel-bundle.js"></script>', '')
            .replace('<title>', '<title><script defer src="bookmarkletPanel-bundle.js"></script>'),
    ]) {
        fs.writeFileSync(frame, html);
        expect(() => verifyRelease(current)).toThrow('Invalid remote document');
    }
});

test('detects changes to copied files', () => {
    const current = release('2.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    const cp = fs.cpSync.bind(fs);
    const treeSpy = jest.spyOn(fs, 'cpSync').mockImplementation((src, dest, options) => {
        cp(src, dest, options);
        fs.writeFileSync(path.join(String(dest), 'extra'), 'unexpected');
    });
    expect(() => stageBookmarklet(current, null, out)).toThrow('Staged bookmarklet manifest mismatch');
    treeSpy.mockRestore();
    const copy = fs.copyFileSync.bind(fs);
    const privacySpy = jest.spyOn(fs, 'copyFileSync').mockImplementation((src, dest, flags) => {
        copy(src, dest, flags);
        if (String(dest).endsWith('privacy.html')) fs.writeFileSync(dest, 'changed');
    });
    expect(() => stageBookmarklet(current, null, out)).toThrow('Staged privacy.html mismatch');
    privacySpy.mockRestore();
});

test('runs the stage and verification CLI paths without live requests', async () => {
    const current = release('2.0.0');
    const previous = release('1.0.0');
    const out = path.join(root, 'out');
    fs.mkdirSync(out);
    const absent: typeof fetch = async () => new Response(null, { status: 404 });
    for (const args of [[], [current], [current, '-']])
        await expect(main(args, absent)).rejects.toThrow('Expected current release');
    await main([current, '-', out], absent);
    await main([current, previous, out], absent);
    await main(['--verify-deployed', current, '-', out], absent);
    await main(['--verify-deployed', current, previous, out], absent);
    const oldArgs = process.argv;
    const oldExit = process.exitCode;
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(absent);
    const logSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
        process.argv = ['node', 'script', '--verify-deployed', current, '-', out];
        await runCli();
        process.argv = ['node', 'script'];
        await runCli();
        expect(process.exitCode).toBe(1);
    } finally {
        process.argv = oldArgs;
        process.exitCode = oldExit;
        fetchSpy.mockRestore();
        logSpy.mockRestore();
    }
});

test.each(['master', 'develop'])('integrates selected master releases with the %s phone tree', (branch) => {
    const current = release('2.0.0');
    const previous = release('1.0.0');
    const repo = path.join(root, 'history');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
    git('init');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'user.name', 'Test');
    fs.mkdirSync(path.join(repo, 'scripts', 'build-site'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'scripts', 'build-site', 'bookmarklet.ts'), 'test');
    for (const version of ['1.0.0', '2.0.0']) {
        fs.writeFileSync(path.join(repo, 'version'), version);
        git('add', '.');
        git('commit', '-m', version);
        git('tag', `v${version}`);
    }
    const releases = path.join(root, 'releases.json');
    fs.writeFileSync(
        releases,
        JSON.stringify([
            [
                { tag_name: 'v1.0.0', draft: false, prerelease: false, published_at: '2024-01-01' },
                { tag_name: 'v2.0.0', draft: false, prerelease: true, published_at: '2024-02-01' },
                { tag_name: 'v3.0.0-dev', draft: false, prerelease: true, published_at: '2024-03-01' },
            ],
        ]),
    );
    const selector = path.resolve(__dirname, '../../.github/scripts/select-pages-release.sh');
    const select = (...args: string[]) =>
        execFileSync('bash', [selector, releases, repo, ...args], { encoding: 'utf8' })
            .trim()
            .split('\t')[0];
    const paths: Record<string, string> = { 'v1.0.0': previous, 'v2.0.0': current };
    const masterTag = select('master');
    const previousTag = select('previous', masterTag);
    const out = path.join(root, branch);
    fs.mkdirSync(path.join(out, 'remote', 'v3'), { recursive: true });
    fs.writeFileSync(path.join(out, 'remote', 'v3', 'index.html'), `${branch} phone`);
    fs.mkdirSync(path.join(out, 'bookmarklet'));
    fs.writeFileSync(path.join(out, 'bookmarklet', 'dispatch-only'), branch);
    stageBookmarklet(paths[masterTag], paths[previousTag], out);
    expect(fs.readFileSync(path.join(out, 'remote', 'v3', 'index.html'), 'utf8')).toBe(`${branch} phone`);
    expect(fs.existsSync(path.join(out, 'bookmarklet', 'dispatch-only'))).toBe(false);
    expect(fs.readFileSync(path.join(out, 'privacy.html'), 'utf8')).toBe('2.0.0 privacy.html');
    expect(fs.readFileSync(path.join(out, 'privacy.lv.html'), 'utf8')).toBe('2.0.0 privacy.lv.html');
    expect(fs.readFileSync(path.join(out, 'bookmarklet', '1.0.0', 'loader.js'), 'utf8')).toBe(
        '1.0.0 bookmarkletLoader-bundle.js',
    );
});
