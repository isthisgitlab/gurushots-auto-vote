jest.unmock('fs');

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildBookmarkletSite, escapeBookmarkletHref, rawBookmarkletHref } from '../../scripts/build-site/bookmarklet';

test('preserves percent escapes and quotes in the generated bookmarklet', () => {
    const href = escapeBookmarkletHref(
        rawBookmarkletHref('https://example.test/a%20b?x=1&y=2', 'test "value" <tag>\u2028'),
    );
    expect(href).toContain(String.raw`s.src=&quot;https://example.test/a\u002520b?x=1\u0026y=2&quot;`);
    expect(href).toContain(String.raw`s.integrity=&quot;test \&quot;value\&quot; \u003ctag\u003e\u2028&quot;`);
});

test('stages the bookmarklet documents and pins the loader digest', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bookmarklet-'));
    try {
        const dist = path.join(root, 'dist');
        const bundles = path.join(root, 'bundles');
        const out = path.join(root, 'site');
        fs.mkdirSync(dist);
        fs.mkdirSync(bundles);
        buildBookmarkletSite(out, dist, root, '1.2.3', bundles);
        expect(fs.existsSync(out)).toBe(false);
        fs.writeFileSync(path.join(bundles, 'bookmarkletLoader-bundle.js'), 'bookmarkletLoader-bundle.js');
        expect(() => buildBookmarkletSite(out, dist, root, '1.2.3', bundles)).toThrow('Incomplete bookmarklet bundles');
        for (const name of ['bookmarkletPanel-bundle.js', 'bookmarkletControl-bundle.js'])
            fs.writeFileSync(path.join(bundles, name), name);
        for (const name of ['styles.css', 'THIRD_PARTY_NOTICES.txt']) fs.writeFileSync(path.join(dist, name), name);
        for (const name of ['LICENSE', 'NOTICE']) fs.writeFileSync(path.join(root, name), name);
        expect(() => buildBookmarkletSite(out, dist, root, '../other', bundles)).toThrow('Invalid bookmarklet version');
        const modelDir = path.join(root, 'out', 'bookmarklet-model');
        fs.mkdirSync(modelDir, { recursive: true });
        for (const metadata of [{}, { directory: 'model/invalid/' }]) {
            fs.writeFileSync(path.join(modelDir, 'current.json'), JSON.stringify(metadata));
            expect(() => buildBookmarkletSite(out, dist, root, '1.2.3', bundles)).toThrow(
                'Invalid bookmarklet model directory',
            );
        }
        fs.rmSync(path.join(modelDir, 'current.json'));
        buildBookmarkletSite(out, dist, root, '1.2.3', bundles);
        const target = path.join(out, 'bookmarklet');
        const digest = createHash('sha384').update('bookmarkletLoader-bundle.js').digest('base64');
        const installer = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
        expect(installer).toContain(`sha384-${digest}`);
        expect(installer).toContain('/bookmarklet/1.2.3/loader.js');
        expect(installer).toContain('no-referrer');
        expect(installer).toContain('Sign in to GuruShots and click the bookmark there to open the app.');
        expect(installer).toContain('GuruShots automātiskā balsošana');
        expect(installer).toContain('Clearing GuruShots site data deletes them.');
        for (const [dir, name] of [
            ['remote', 'bookmarkletPanel'],
            ['control', 'bookmarkletControl'],
        ]) {
            const html = fs.readFileSync(path.join(target, dir, 'index.html'), 'utf8');
            expect(html).toContain('id="root"');
            expect(html).toContain(`${name}-bundle.js`);
        }
        expect(fs.readFileSync(path.join(target, 'LICENSE'), 'utf8')).toBe('LICENSE');

        const modelDigest = 'a'.repeat(64);
        const relativeDirectory = `model/${modelDigest}/`;
        fs.mkdirSync(path.join(modelDir, modelDigest));
        fs.writeFileSync(path.join(modelDir, modelDigest, 'fixture-model'), 'model');
        fs.writeFileSync(path.join(modelDir, 'current.json'), JSON.stringify({ directory: relativeDirectory }));
        buildBookmarkletSite(out, dist, root, '1.2.3', bundles);
        expect(fs.readFileSync(path.join(target, '1.2.3', relativeDirectory, 'fixture-model'), 'utf8')).toBe('model');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
