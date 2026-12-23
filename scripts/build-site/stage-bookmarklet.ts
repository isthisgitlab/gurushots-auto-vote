import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { runIfMain } from '../lib/run-if-main';
import { bookmarkletHref } from './bookmarklet';
import { REMOTE_PAGES_ORIGIN } from '../../src/ts/core/remote/relays';

type Manifest = Record<string, string>;

const digest = (file: string): string => createHash('sha384').update(fs.readFileSync(file)).digest('base64');

const manifest = (dir: string, prefix = ''): Manifest => {
    const result: Manifest = {};
    for (const entry of fs.readdirSync(path.join(dir, prefix), { withFileTypes: true })) {
        const name = path.posix.join(prefix, entry.name);
        if (entry.isDirectory()) Object.assign(result, manifest(dir, name));
        else if (entry.isFile()) result[name] = digest(path.join(dir, name));
        else throw new Error(`Unsupported site entry: ${name}`);
    }
    return result;
};

const versionOf = (root: string): string => {
    const value = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?$/.test(value.version)) throw new Error('Invalid release version');
    return value.version;
};

const verifyRelease = (root: string): { tree: string; version: string } => {
    const version = versionOf(root);
    const tree = path.join(root, 'dist-site', 'bookmarklet');
    const loader = path.join(tree, version, 'loader.js');
    const html = fs.readFileSync(path.join(tree, 'index.html'), 'utf8');
    const expectedLink = `<a href="${bookmarkletHref(version, `sha384-${digest(loader)}`)}">`;
    const linkPattern = expectedLink.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = html.match(
        /^<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>[^<]*<\/title><\/head><body>([\s\S]*)<\/body><\/html>\s*$/i,
    );
    const installer = new RegExp(
        String.raw`^<h1>[^<]*</h1><p>[^<]*</p>${linkPattern}[^<]*</a><section lang="lv"><h2>[^<]*</h2><p>[^<]*</p>${linkPattern}[^<]*</a></section><footer><a href="\.\./privacy\.html">[^<]*</a> · <a href="\.\./privacy\.lv\.html" lang="lv">[^<]*</a> · <a href="LICENSE">[^<]*</a> · <a href="NOTICE">[^<]*</a> · <a href="control/THIRD_PARTY_NOTICES\.txt">[^<]*</a></footer>$`,
    );
    if (!body || !installer.test(body[1])) throw new Error(`Installer digest mismatch for ${version}`);
    for (const [dir, bundle] of [
        ['remote', 'bookmarkletPanel'],
        ['control', 'bookmarkletControl'],
    ]) {
        const document = fs.readFileSync(path.join(tree, dir, 'index.html'), 'utf8');
        const frame = new RegExp(
            String.raw`^<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="[^"]*"><link rel="stylesheet" href="styles\.css"><script defer src="${bundle}-bundle\.js"></script><title>[^<]*</title></head><body><div id="root"></div></body></html>\s*$`,
            'i',
        );
        if (!frame.test(document)) throw new Error(`Invalid ${dir} document`);
        for (const name of [`${bundle}-bundle.js`, 'styles.css', 'THIRD_PARTY_NOTICES.txt'])
            if (!fs.statSync(path.join(tree, dir, name)).isFile()) throw new Error(`Missing ${dir}/${name}`);
    }
    for (const name of ['LICENSE', 'NOTICE'])
        if (!fs.statSync(path.join(tree, name)).isFile()) throw new Error(`Missing ${name}`);
    return { tree, version };
};

const prepareRetainedManifest = (
    retained: { tree: string; version: string },
    release: { tree: string; version: string },
    expected: Manifest,
): void => {
    if (retained.version === release.version) throw new Error('Retained version equals current version');
    const retainedManifest = manifest(retained.tree);
    for (const [name, hash] of Object.entries(retainedManifest)) {
        if (!name.startsWith(`${retained.version}/`) || name === `${retained.version}/loader.js`) continue;
        if (name in expected) throw new Error(`Retained file collision: ${name}`);
        expected[name] = hash;
    }
    for (const [source, dest] of [
        [`${retained.version}/loader.js`, `${retained.version}/loader.js`],
        ['LICENSE', `${retained.version}/LICENSE`],
        ['NOTICE', `${retained.version}/NOTICE`],
        ['remote/THIRD_PARTY_NOTICES.txt', `${retained.version}/THIRD_PARTY_NOTICES.txt`],
        ['control/THIRD_PARTY_NOTICES.txt', `${retained.version}/THIRD_PARTY_NOTICES-control.txt`],
    ]) {
        if (dest in expected) throw new Error(`Retained file collision: ${dest}`);
        expected[dest] = retainedManifest[source];
    }
};

const copyRetainedTree = (retained: { tree: string; version: string }, target: string): void => {
    const dest = path.join(target, retained.version);
    fs.mkdirSync(dest, { recursive: true });
    fs.copyFileSync(path.join(retained.tree, retained.version, 'loader.js'), path.join(dest, 'loader.js'));
    for (const dir of ['remote', 'control', 'model']) {
        const source = path.join(retained.tree, retained.version, dir);
        if (fs.existsSync(source)) fs.cpSync(source, path.join(dest, dir), { recursive: true });
    }
    for (const name of ['LICENSE', 'NOTICE']) fs.copyFileSync(path.join(retained.tree, name), path.join(dest, name));
    fs.copyFileSync(
        path.join(retained.tree, 'remote', 'THIRD_PARTY_NOTICES.txt'),
        path.join(dest, 'THIRD_PARTY_NOTICES.txt'),
    );
    fs.copyFileSync(
        path.join(retained.tree, 'control', 'THIRD_PARTY_NOTICES.txt'),
        path.join(dest, 'THIRD_PARTY_NOTICES-control.txt'),
    );
};

const stageBookmarklet = (current: string, previous: string | null, output: string): void => {
    const release = verifyRelease(current);
    const expected = manifest(release.tree);
    const retained = previous ? verifyRelease(previous) : null;
    if (retained) prepareRetainedManifest(retained, release, expected);
    const privacy = ['privacy.html', 'privacy.lv.html'];
    const privacyDigests = privacy.map((name) => digest(path.join(current, 'dist-site', name)));
    const target = path.join(output, 'bookmarklet');
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(release.tree, target, { recursive: true });
    if (retained) copyRetainedTree(retained, target);
    for (const name of privacy) fs.copyFileSync(path.join(current, 'dist-site', name), path.join(output, name));
    const actual = manifest(target);
    if (JSON.stringify(Object.entries(actual).sort()) !== JSON.stringify(Object.entries(expected).sort()))
        throw new Error('Staged bookmarklet manifest mismatch');
    privacy.forEach((name, i) => {
        if (digest(path.join(output, name)) !== privacyDigests[i]) throw new Error(`Staged ${name} mismatch`);
    });
};

const verifyDeployedLoaders = async (
    current: string,
    previous: string | null,
    output: string,
    request: typeof fetch,
): Promise<void> => {
    for (const root of [current, ...(previous ? [previous] : [])]) {
        const version = versionOf(root);
        const response = await request(`${REMOTE_PAGES_ORIGIN}/bookmarklet/${version}/loader.js`, {
            redirect: 'error',
            signal: AbortSignal.timeout(30000),
            cache: 'no-store',
        });
        if (response.status === 404) continue;
        if (response.status !== 200)
            throw new Error(`Unable to verify deployed loader ${version}: HTTP ${response.status}`);
        const served = Buffer.from(await response.arrayBuffer());
        const staged = fs.readFileSync(path.join(output, 'bookmarklet', version, 'loader.js'));
        if (!served.equals(staged)) throw new Error(`Deployed loader mismatch for ${version}`);
    }
};

const main = async (args: string[], request: typeof fetch): Promise<void> => {
    const verify = args[0] === '--verify-deployed';
    const [current, previous, output] = verify ? args.slice(1) : args;
    if (!current || !previous || !output)
        throw new Error('Expected current release, previous release or -, and output directory');
    if (verify) await verifyDeployedLoaders(current, previous === '-' ? null : previous, output, request);
    else stageBookmarklet(current, previous === '-' ? null : previous, output);
};
const runCli = (): Promise<void> =>
    main(process.argv.slice(2), fetch).catch((error: Error) => {
        console.error(error);
        process.exitCode = 1;
    });
runIfMain(require.main, module, runCli);
export { main, manifest, runCli, stageBookmarklet, verifyDeployedLoaders, verifyRelease };
