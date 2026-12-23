import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { remoteCsp } from '../build-react/csp';
import { REMOTE_PAGES_ORIGIN } from '../../src/ts/core/remote/relays';

// The browser URL-decodes javascript: links before it evaluates the source.
const bookmarkletString = (value: string): string =>
    JSON.stringify(value).replace(
        /[<>&%\u2028\u2029]/gu,
        (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`,
    );

const rawBookmarkletHref = (url: string, integrity: string, stable = false): string => {
    const gate = stable
        ? `if(window.top!==window||location.origin!=='https://gurushots.com'){alert('Open this bookmark on the top-level GuruShots page.');return}`
        : '';
    const failure = stable
        ? `s.onerror=()=>alert('Could not load the bookmarklet. Check your connection and try again.');`
        : '';
    const script = `javascript:(()=>{${gate}const s=document.createElement('script');s.src=${bookmarkletString(url)};s.integrity=${bookmarkletString(integrity)};s.crossOrigin='anonymous';s.referrerPolicy='no-referrer';${failure}document.head.appendChild(s)})()`;
    return script;
};

const escapeBookmarkletHref = (href: string): string => href.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
const bookmarkletHref = (version: string, integrity: string): string =>
    escapeBookmarkletHref(rawBookmarkletHref(`${REMOTE_PAGES_ORIGIN}/bookmarklet/${version}/loader.js`, integrity));

const stageLocalModel = (root: string, versionDir: string): void => {
    const source = path.join(root, 'out', 'bookmarklet-model');
    const metadata = path.join(source, 'current.json');
    if (!fs.existsSync(metadata)) return;
    const { directory } = JSON.parse(fs.readFileSync(metadata, 'utf8')) as { directory?: string };
    const digest = /^model\/([a-f0-9]{64})\/$/.exec(directory ?? '')?.[1];
    if (!digest) throw new Error('Invalid bookmarklet model directory');
    fs.cpSync(path.join(source, digest), path.join(versionDir, 'model', digest), { recursive: true });
};

const buildBookmarkletSite = (out: string, dist: string, root: string, version: string, bundles = dist): void => {
    const names = ['bookmarkletLoader-bundle.js', 'bookmarkletPanel-bundle.js', 'bookmarkletControl-bundle.js'];
    const present = names.filter((name) => fs.existsSync(path.join(bundles, name)));
    if (present.length === 0) return;
    if (present.length !== names.length) throw new Error('Incomplete bookmarklet bundles');
    if (!/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?$/.test(version)) throw new Error('Invalid bookmarklet version');
    const target = path.join(out, 'bookmarklet');
    fs.rmSync(target, { recursive: true, force: true });
    const versionDir = path.join(target, version);
    fs.mkdirSync(versionDir, { recursive: true });
    const loader = fs.readFileSync(path.join(bundles, names[0]));
    fs.writeFileSync(path.join(versionDir, 'loader.js'), loader);
    stageLocalModel(root, versionDir);
    const integrity = `sha384-${createHash('sha384').update(loader).digest('base64')}`;
    const escaped = bookmarkletHref(version, integrity);
    fs.writeFileSync(
        path.join(target, 'index.html'),
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Install bookmarklet</title></head><body><h1>Install bookmarklet</h1><p>Drag this link to your bookmarks bar. Sign in to GuruShots and click the bookmark there to open the app. Keep the tab open while automatic actions are running. This browser stores your settings and pending action records. Clearing GuruShots site data deletes them. Replace the bookmark when you install a new version.</p><a href="${escaped}">GuruShots Auto Vote</a><section lang="lv"><h2>Grāmatzīmes instalēšana</h2><p>Ievelciet šo saiti grāmatzīmju joslā. Pierakstieties GuruShots un noklikšķiniet uz grāmatzīmes, lai atvērtu lietotni. Kamēr notiek automātiskās darbības, atstājiet cilni atvērtu. Šajā pārlūkā glabājas iestatījumi un nepabeigto darbību ieraksti. Tos izdzēš, notīrot GuruShots vietnes datus. Instalējot jaunu versiju, aizstājiet veco grāmatzīmi.</p><a href="${escaped}">GuruShots automātiskā balsošana</a></section><footer><a href="../privacy.html">Privacy</a> · <a href="../privacy.lv.html" lang="lv">Privātums</a> · <a href="LICENSE">License</a> · <a href="NOTICE">Notice</a> · <a href="control/THIRD_PARTY_NOTICES.txt">Third-party notices</a></footer></body></html>\n`,
    );
    for (const [dir, name, csp] of [
        ['remote', 'bookmarkletPanel', "default-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'"],
        ['control', 'bookmarkletControl', remoteCsp],
    ] as const) {
        const page = path.join(target, dir);
        fs.mkdirSync(page, { recursive: true });
        const policy = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
        fs.writeFileSync(
            path.join(page, 'index.html'),
            `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${policy}<link rel="stylesheet" href="styles.css"><script defer src="${name}-bundle.js"></script><title>Remote access</title></head><body><div id="root"></div></body></html>\n`,
        );
        fs.copyFileSync(path.join(bundles, `${name}-bundle.js`), path.join(page, `${name}-bundle.js`));
        fs.copyFileSync(path.join(dist, 'styles.css'), path.join(page, 'styles.css'));
        fs.copyFileSync(path.join(dist, 'THIRD_PARTY_NOTICES.txt'), path.join(page, 'THIRD_PARTY_NOTICES.txt'));
        fs.cpSync(page, path.join(versionDir, dir), { recursive: true });
    }
    for (const name of ['LICENSE', 'NOTICE']) fs.copyFileSync(path.join(root, name), path.join(target, name));
};

export { rawBookmarkletHref, escapeBookmarkletHref, bookmarkletHref, buildBookmarkletSite };
