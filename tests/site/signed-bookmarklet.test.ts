jest.unmock('fs');
jest.unmock('path');
import { generateKeyPairSync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isRecordOf, isShape, isString, parseJsonAs } from '../helpers/parseJson';
import { buildBookmarkletSite } from '../../scripts/build-site/bookmarklet';
import {
    packBookmarklet,
    readBookmarkletArchive,
    signArchive,
    stageSignedBookmarklet,
    verifyArchive,
} from '../../scripts/build-site/signed-bookmarklet';

const source = 'a'.repeat(40);
const commit = 'b'.repeat(40);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
let root: string;
beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-bookmarklet-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));
const release = (version: string) => {
    const dir = path.join(root, version);
    fs.mkdirSync(dir);
    for (const name of [
        'bookmarkletLoader-bundle.js',
        'bookmarkletPanel-bundle.js',
        'bookmarkletControl-bundle.js',
        'styles.css',
        'THIRD_PARTY_NOTICES.txt',
        'LICENSE',
        'NOTICE',
        'privacy.html',
        'privacy.lv.html',
    ])
        fs.writeFileSync(path.join(dir, name), `${version} ${name}`);
    buildBookmarkletSite(dir, dir, dir, version);
    const archive = packBookmarklet(path.join(dir, 'bookmarklet'), `v${version}`, source);
    const signed = signArchive(archive, `v${version}`, source, commit, privateKey);
    return { archive, signed, tag: `v${version}`, source, commit };
};

test('stages two verified releases and keeps a stable bootstrap', () => {
    const first = release('1.0.0');
    const second = release('2.0.0');
    const out = path.join(root, 'out');
    stageSignedBookmarklet(first, null, out, publicKey);
    const bootstrap = fs.readFileSync(path.join(out, 'bookmarklet/bootstrap.js'));
    stageSignedBookmarklet(second, first, out, publicKey);
    expect(fs.readFileSync(path.join(out, 'bookmarklet/bootstrap.js'))).toEqual(bootstrap);
    expect(fs.readFileSync(path.join(out, 'bookmarklet/1.0.0/remote/index.html'), 'utf8')).toContain(
        'bookmarkletPanel-bundle.js',
    );
    expect(fs.readFileSync(path.join(out, 'bookmarklet/2.0.0/control/index.html'), 'utf8')).toContain(
        'bookmarkletControl-bundle.js',
    );
    expect(fs.readFileSync(path.join(out, 'bookmarklet/index.html'), 'utf8')).toContain('/bookmarklet/bootstrap.js');
    expect(fs.readFileSync(path.join(out, 'bookmarklet/manifest.json'), 'utf8')).toBe(second.signed);
    expect(fs.readFileSync(path.join(out, 'privacy.html'), 'utf8')).toBe('2.0.0 privacy.html');
    expect(fs.readFileSync(path.join(out, 'privacy.lv.html'), 'utf8')).toBe('2.0.0 privacy.lv.html');
});

test('rejects altered inventory, identity, signature and malformed archives before staging', () => {
    const current = release('1.0.0');
    const out = path.join(root, 'out');
    const archive = parseJsonAs(current.archive.toString(), isShape({ files: isRecordOf(isString) }));
    archive.files['1.0.0/loader.js'] = Buffer.from('altered').toString('base64');
    const altered = Buffer.from(JSON.stringify(archive));
    expect(() => verifyArchive(altered, current.signed, current.tag, source, commit, publicKey)).toThrow(
        'inventory mismatch',
    );
    expect(() =>
        verifyArchive(current.archive, current.signed, current.tag, source, 'c'.repeat(40), publicKey),
    ).toThrow('identity mismatch');
    expect(() =>
        verifyArchive(
            current.archive,
            current.signed,
            current.tag,
            source,
            commit,
            generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey,
        ),
    ).toThrow('signature');
    delete archive.files['1.0.0/loader.js'];
    expect(() => readBookmarkletArchive(Buffer.from(JSON.stringify(archive)), current.tag, source)).toThrow(
        'inventory',
    );
    expect(() => stageSignedBookmarklet({ ...current, archive: altered }, null, out, publicKey)).toThrow();
    expect(fs.existsSync(out)).toBe(false);
});

test('release commands pack, sign, verify and stage with fixture keys', () => {
    const { main } = require('../../scripts/bookmarklet-release') as typeof import('../../scripts/bookmarklet-release');
    const { createHash } = require('node:crypto') as typeof import('node:crypto');
    release('3.0.0');
    const savedEnv = { ...process.env };
    const savedArgs = process.argv;
    const archive = path.join(root, 'archive.json');
    const signed = path.join(root, 'signed.json');
    const run = (command: string) => {
        process.argv = ['node', 'bookmarklet-release', command];
        main();
    };
    try {
        Object.assign(process.env, {
            BOOKMARKLET_TREE: path.join(root, '3.0.0/bookmarklet'),
            BOOKMARKLET_ARCHIVE: archive,
            BOOKMARKLET_TAG: 'v3.0.0',
            BOOKMARKLET_SOURCE: source,
            BOOKMARKLET_COMMIT: commit,
            BOOKMARKLET_MANIFEST: signed,
            BOOKMARKLET_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
            BOOKMARKLET_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
            BOOKMARKLET_OUTPUT: path.join(root, 'output'),
        });
        run('pack');
        const digest = createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
        process.env.BOOKMARKLET_ARCHIVE_SHA256 = digest;
        run('sign');
        Object.assign(process.env, {
            CURRENT_ARCHIVE: archive,
            CURRENT_MANIFEST: signed,
            CURRENT_ARCHIVE_SHA256: digest,
            CURRENT_TAG: 'v3.0.0',
            CURRENT_SOURCE: source,
            CURRENT_COMMIT: commit,
        });
        run('verify');
        run('stage');
        expect(fs.readFileSync(path.join(root, 'output/privacy.html'), 'utf8')).toBe('3.0.0 privacy.html');
        const previous = release('2.0.0');
        const previousArchive = path.join(root, 'previous.json');
        const previousManifest = path.join(root, 'previous-manifest.json');
        fs.writeFileSync(previousArchive, previous.archive);
        fs.writeFileSync(previousManifest, previous.signed);
        Object.assign(process.env, {
            PREVIOUS_ARCHIVE: previousArchive,
            PREVIOUS_MANIFEST: previousManifest,
            PREVIOUS_ARCHIVE_SHA256: createHash('sha256').update(previous.archive).digest('hex'),
            PREVIOUS_TAG: previous.tag,
            PREVIOUS_SOURCE: source,
            PREVIOUS_COMMIT: commit,
        });
        run('stage');
        expect(fs.existsSync(path.join(root, 'output/bookmarklet/2.0.0/loader.js'))).toBe(true);
        process.env.CURRENT_ARCHIVE_SHA256 = 'f'.repeat(64);
        expect(() => run('verify')).toThrow('digest mismatch');
        process.env.CURRENT_ARCHIVE_SHA256 = 'invalid';
        expect(() => run('verify')).toThrow('digest mismatch');
        process.env.CURRENT_ARCHIVE_SHA256 = digest;
        process.env.BOOKMARKLET_PRIVATE_KEY = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
            .privateKey.export({ type: 'pkcs8', format: 'pem' })
            .toString();
        expect(() => run('sign')).toThrow('Invalid bookmarklet signing key');
        process.env.BOOKMARKLET_PRIVATE_KEY = generateKeyPairSync('ed25519')
            .privateKey.export({ type: 'pkcs8', format: 'pem' })
            .toString();
        expect(() => run('sign')).toThrow('Invalid bookmarklet signing key');
        process.env.BOOKMARKLET_PUBLIC_KEY = generateKeyPairSync('ec', { namedCurve: 'secp384r1' })
            .publicKey.export({ type: 'spki', format: 'pem' })
            .toString();
        expect(() => run('verify')).toThrow('Invalid bookmarklet public key');
        process.env.BOOKMARKLET_PUBLIC_KEY = generateKeyPairSync('ed25519')
            .publicKey.export({ type: 'spki', format: 'pem' })
            .toString();
        expect(() => run('verify')).toThrow('Invalid bookmarklet public key');
        process.env.BOOKMARKLET_PUBLIC_KEY = publicKey.export({ type: 'spki', format: 'pem' }).toString();
        expect(() => run('unknown')).toThrow('Invalid bookmarklet release command');
        delete process.env.BOOKMARKLET_TREE;
        expect(() => run('pack')).toThrow('Missing BOOKMARKLET_TREE');
    } finally {
        process.env = savedEnv;
        process.argv = savedArgs;
    }
});

test('rejects invalid archive data at each boundary', () => {
    const current = release('1.0.0');
    const value = parseJsonAs(
        current.archive.toString(),
        isShape({ tag: isString, source: isString, files: isRecordOf(isString) }),
    );
    const read = (input: object | null | string | number, tag = current.tag, sourceId = source) =>
        readBookmarkletArchive(Buffer.from(JSON.stringify(input)), tag, sourceId);
    for (const input of [null, [], 'text', 1]) expect(() => read(input)).toThrow('Invalid bookmarklet archive');
    for (const input of [
        { ...value, extra: true },
        { ...value, tag: 'v2.0.0' },
        { ...value, source: 'c'.repeat(40) },
        { ...value, files: null },
        { ...value, files: 'text' },
        { ...value, files: [] },
    ])
        expect(() => read(input)).toThrow('Invalid bookmarklet archive identity');
    expect(() => read(value, current.tag, 'invalid')).toThrow('identity');
    expect(() => read(value, '../bad')).toThrow('tag');
    expect(() => readBookmarkletArchive(Buffer.alloc(50_000_001), current.tag, source)).toThrow('too large');
    for (const invalid of [7, '!', '', 'Zh==']) {
        const input = { ...value, files: { ...value.files, '1.0.0/loader.js': invalid } };
        expect(() => read(input)).toThrow('Invalid bookmarklet file');
    }
    const badFrame = {
        ...value,
        files: { ...value.files, '1.0.0/remote/index.html': Buffer.from('bad').toString('base64') },
    };
    expect(() => read(badFrame)).toThrow('Invalid remote document');
    expect(() => signArchive(current.archive, current.tag, source, 'bad', privateKey)).toThrow(
        'Invalid release commit',
    );
    expect(() => stageSignedBookmarklet(current, current, path.join(root, 'out'), publicKey)).toThrow(
        'Retained version',
    );
    expect(() => packBookmarklet(path.join(root, '1.0.0/bookmarklet'), current.tag, 'bad')).toThrow('Invalid source');
    const loader = path.join(root, '1.0.0/bookmarklet/1.0.0/loader.js');
    fs.unlinkSync(loader);
    expect(() => packBookmarklet(path.join(root, '1.0.0/bookmarklet'), current.tag, source)).toThrow(
        'Invalid bookmarklet file',
    );
    fs.symlinkSync('missing', loader);
    expect(() => packBookmarklet(path.join(root, '1.0.0/bookmarklet'), current.tag, source)).toThrow(
        'Invalid bookmarklet file',
    );
});

test('Pages selects exact release inventories and rejects a changed inventory', () => {
    const { createHash } = require('node:crypto') as typeof import('node:crypto');
    const history = path.join(root, 'master-history');
    const temp = path.join(root, 'temp');
    const releases = path.join(root, 'releases');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(history);
    fs.mkdirSync(temp);
    fs.mkdirSync(releases);
    fs.mkdirSync(bin);
    const git = (...args: string[]) => execFileSync('git', ['-C', history, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.email', 'fixture@example.invalid');
    git('config', 'user.name', 'Fixture');
    fs.mkdirSync(path.join(history, 'scripts/build-site'), { recursive: true });
    fs.writeFileSync(path.join(history, 'scripts/build-site/bookmarklet.ts'), 'fixture');
    const entries = [];
    const commits: string[] = [];
    for (const tag of ['v1.0.0', 'v2.0.0']) {
        fs.writeFileSync(path.join(history, 'source'), tag);
        git('add', '.');
        git('commit', '-qm', `source ${tag}`);
        const sourceId = git('rev-parse', 'HEAD');
        const dir = path.join(releases, tag);
        fs.mkdirSync(dir);
        const inventory = JSON.stringify({
            source: sourceId,
            assets: [{ name: 'bookmarklet-archive.json', sha256: 'a'.repeat(64) }],
        });
        fs.writeFileSync(path.join(dir, 'release-inventory.json'), inventory);
        fs.writeFileSync(path.join(dir, 'bookmarklet-archive.json'), 'archive');
        fs.writeFileSync(path.join(dir, 'bookmarklet-manifest.json'), 'manifest');
        const digest = createHash('sha256').update(inventory).digest('hex');
        fs.writeFileSync(path.join(history, 'bump'), tag);
        git('add', '.');
        git('commit', '-qm', `release ${tag}`, '-m', `Release inventory SHA-256: ${digest}`);
        git('tag', tag);
        commits.push(git('rev-parse', 'HEAD'));
        entries.push({ tag_name: tag, draft: false, prerelease: false, published_at: tag });
    }
    fs.writeFileSync(path.join(temp, 'master-releases.json'), JSON.stringify([entries]));
    fs.mkdirSync(path.join(root, '.github/scripts'), { recursive: true });
    fs.copyFileSync(
        path.resolve('.github/scripts/select-pages-release.sh'),
        path.join(root, '.github/scripts/select-pages-release.sh'),
    );
    fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\ncp "$FIXTURE_RELEASES/$3/"* "$7/"\n', { mode: 0o755 });
    fs.writeFileSync(
        path.join(bin, 'node'),
        '#!/bin/sh\nprintf "%s\\n%s\\n" "$CURRENT_TAG" "$PREVIOUS_TAG" > "$FIXTURE_OUTPUT"\n',
        { mode: 0o755 },
    );
    const script = path.resolve('.github/scripts/stage-signed-bookmarklet.sh');
    const output = path.join(root, 'called');
    const environment = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        RUNNER_TEMP: temp,
        REPO: 'fixture/repo',
        FIXTURE_RELEASES: releases,
        FIXTURE_OUTPUT: output,
        CURRENT_TAG: 'v1.0.0',
        CURRENT_COMMIT: commits[0],
        FIRST_SIGNED_TAG: 'v1.0.0',
        BOOKMARKLET_PUBLIC_KEY: 'fixture',
        BOOKMARKLET_OUTPUT: root,
    };
    const run = () => execFileSync('bash', [script], { cwd: root, env: environment, stdio: 'pipe' });
    run();
    expect(fs.readFileSync(output, 'utf8')).toBe('v1.0.0\n\n');
    environment.CURRENT_TAG = 'v2.0.0';
    environment.CURRENT_COMMIT = commits[1];
    run();
    expect(fs.readFileSync(output, 'utf8')).toBe('v2.0.0\nv1.0.0\n');
    fs.writeFileSync(path.join(releases, 'v1.0.0/release-inventory.json'), 'changed');
    expect(run).toThrow();
});
