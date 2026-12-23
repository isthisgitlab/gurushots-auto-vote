import { createHash, type KeyLike } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
    bookmarkletProductionFiles as files,
    createBookmarkletBootstrap,
    signBookmarkletManifest,
    verifyBookmarkletManifest,
} from '../bookmarklet-update';
import { rawBookmarkletHref, escapeBookmarkletHref } from './bookmarklet';
import { REMOTE_PAGES_ORIGIN } from '../../src/ts/core/remote/relays';
import { readBookmarkletFile } from '../lib/read-bookmarklet-file';

const origin = `${REMOTE_PAGES_ORIGIN}/bookmarklet/`;
const sri = (data: Buffer): string => `sha384-${createHash('sha384').update(data).digest('base64')}`;
const versionFromTag = (tag: string): string => {
    if (!/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(tag)) throw new Error('Invalid bookmarklet release tag');
    return tag.slice(1);
};

type Archive = { tag: string; source: string; files: Record<string, string> };
const packBookmarklet = (tree: string, tag: string, source: string): Buffer => {
    const version = versionFromTag(tag);
    if (!/^[0-9a-f]{40}$/.test(source)) throw new Error('Invalid source commit');
    const content: Record<string, string> = {};
    for (const name of files(version)) {
        const sourceName = name.endsWith('/LICENSE') ? 'LICENSE' : name.endsWith('/NOTICE') ? 'NOTICE' : name;
        const input = name.startsWith('privacy.') ? path.join(tree, '..', name) : path.join(tree, sourceName);
        const bytes = readBookmarkletFile(input);
        if (!bytes) throw new Error(`Invalid bookmarklet file: ${sourceName}`);
        content[name] = bytes.toString('base64');
    }
    return Buffer.from(JSON.stringify({ tag, source, files: content } satisfies Archive));
};

const readBookmarkletArchive = (archive: Buffer, tag: string, source: string): Record<string, Buffer> => {
    const version = versionFromTag(tag);
    if (archive.length > 50_000_000) throw new Error('Bookmarklet archive is too large');
    const value: unknown = JSON.parse(archive.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid bookmarklet archive');
    const data = value as Record<string, unknown>;
    if (
        Object.keys(data).sort().join(',') !== 'files,source,tag' ||
        data.tag !== tag ||
        data.source !== source ||
        !/^[0-9a-f]{40}$/.test(source) ||
        !data.files ||
        typeof data.files !== 'object' ||
        Array.isArray(data.files)
    )
        throw new Error('Invalid bookmarklet archive identity');
    const entries = data.files as Record<string, unknown>;
    if (Object.keys(entries).sort().join('\n') !== files(version).join('\n'))
        throw new Error('Invalid bookmarklet archive inventory');
    const result: Record<string, Buffer> = {};
    for (const name of files(version)) {
        const encoded = entries[name];
        if (
            typeof encoded !== 'string' ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
        )
            throw new Error(`Invalid bookmarklet file: ${name}`);
        const bytes = Buffer.from(encoded, 'base64');
        if (!bytes.length || bytes.toString('base64') !== encoded) throw new Error(`Invalid bookmarklet file: ${name}`);
        result[name] = bytes;
    }
    for (const [dir, bundle] of [
        ['remote', 'bookmarkletPanel'],
        ['control', 'bookmarkletControl'],
    ]) {
        const document = result[`${version}/${dir}/index.html`].toString('utf8');
        const frame = new RegExp(
            String.raw`^<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="[^"]*"><link rel="stylesheet" href="styles\.css"><script defer src="${bundle}-bundle\.js"></script><title>[^<]*</title></head><body><div id="root"></div></body></html>\s*$`,
            'i',
        );
        if (!frame.test(document)) throw new Error(`Invalid ${dir} document`);
    }
    return result;
};

const signArchive = (archive: Buffer, tag: string, source: string, commit: string, privateKey: KeyLike): string => {
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('Invalid release commit');
    const content = readBookmarkletArchive(archive, tag, source);
    const assets = Object.fromEntries(Object.entries(content).map(([name, data]) => [name, sri(data)]));
    const loader = `${versionFromTag(tag)}/loader.js`;
    return signBookmarkletManifest(privateKey, {
        channel: 'production',
        loader,
        integrity: assets[loader],
        tag,
        commit,
        assets,
    });
};

const verifyArchive = (
    archive: Buffer,
    signed: string,
    tag: string,
    source: string,
    commit: string,
    publicKey: KeyLike,
): Record<string, Buffer> => {
    const content = readBookmarkletArchive(archive, tag, source);
    const payload = verifyBookmarkletManifest(publicKey, signed);
    if (payload.channel !== 'production' || payload.tag !== tag || payload.commit !== commit)
        throw new Error('Signed bookmarklet identity mismatch');
    const actual = Object.fromEntries(Object.entries(content).map(([name, data]) => [name, sri(data)]));
    if (JSON.stringify(Object.entries(actual).sort()) !== JSON.stringify(Object.entries(payload.assets).sort()))
        throw new Error('Signed bookmarklet inventory mismatch');
    return content;
};

type SignedRelease = { archive: Buffer; signed: string; tag: string; source: string; commit: string };
const stageSignedBookmarklet = (
    current: SignedRelease,
    previous: SignedRelease | null,
    output: string,
    publicKey: KeyLike,
): void => {
    const currentFiles = verifyArchive(
        current.archive,
        current.signed,
        current.tag,
        current.source,
        current.commit,
        publicKey,
    );
    const oldFiles = previous
        ? verifyArchive(previous.archive, previous.signed, previous.tag, previous.source, previous.commit, publicKey)
        : {};
    if (previous && previous.tag === current.tag) throw new Error('Retained version equals current version');
    const bootstrap = createBookmarkletBootstrap({ channel: 'production', origin, publicKey });
    const href = escapeBookmarkletHref(rawBookmarkletHref(`${origin}bootstrap.js`, sri(bootstrap), true));
    const target = path.join(output, 'bookmarklet');
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    for (const [name, data] of Object.entries({ ...oldFiles, ...currentFiles })) {
        if (name.startsWith('privacy.')) continue;
        const dest = path.join(target, name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, data);
    }
    for (const name of ['privacy.html', 'privacy.lv.html'])
        fs.writeFileSync(path.join(output, name), currentFiles[name]);
    fs.writeFileSync(path.join(target, 'bootstrap.js'), bootstrap);
    fs.writeFileSync(path.join(target, 'manifest.json'), current.signed);
    const version = versionFromTag(current.tag);
    fs.writeFileSync(
        path.join(target, 'index.html'),
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Install bookmarklet</title></head><body><h1>Install bookmarklet</h1><p>Drag this link to your bookmarks bar. Sign in to GuruShots and click the bookmark there to open the app. Keep the tab open while automatic actions are running. This browser stores your settings and pending action records. Clearing GuruShots site data deletes them. If you already installed the bookmark that updates automatically, keep it.</p><a href="${href}">GuruShots Auto Vote</a><section lang="lv"><h2>Grāmatzīmes instalēšana</h2><p>Ievelciet šo saiti grāmatzīmju joslā. Pierakstieties GuruShots un noklikšķiniet uz grāmatzīmes, lai atvērtu lietotni. Kamēr notiek automātiskās darbības, atstājiet cilni atvērtu. Šajā pārlūkā glabājas iestatījumi un nepabeigto darbību ieraksti. Tos izdzēš, notīrot GuruShots vietnes datus. Ja jau instalējāt grāmatzīmi, kas atjauninās automātiski, saglabājiet to.</p><a href="${href}">GuruShots automātiskā balsošana</a></section><footer><a href="../privacy.html">Privacy</a> · <a href="../privacy.lv.html" lang="lv">Privātums</a> · <a href="${version}/LICENSE">License</a> · <a href="${version}/NOTICE">Notice</a> · <a href="${version}/control/THIRD_PARTY_NOTICES.txt">Third-party notices</a></footer></body></html>\n`,
    );
};

export { files, packBookmarklet, readBookmarkletArchive, signArchive, verifyArchive, stageSignedBookmarklet };
export type { SignedRelease };
