jest.unmock('fs');

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildBookmarkletSite } from '../../scripts/build-site/bookmarklet';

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
        buildBookmarkletSite(out, dist, root, '1.2.3', bundles);
        const target = path.join(out, 'bookmarklet');
        const digest = createHash('sha384').update('bookmarkletLoader-bundle.js').digest('base64');
        const installer = fs.readFileSync(path.join(target, 'index.html'), 'utf8');
        expect(installer).toContain(`sha384-${digest}`);
        expect(installer).toContain('/bookmarklet/1.2.3/loader.js');
        expect(installer).toContain('no-referrer');
        expect(installer).toContain('Desktop pairing is optional.');
        expect(installer).toContain('GuruShots automātiskā balsošana');
        expect(installer).toContain('clearing site data removes them');
        for (const [dir, name] of [
            ['remote', 'bookmarkletPanel'],
            ['control', 'bookmarkletControl'],
        ]) {
            const html = fs.readFileSync(path.join(target, dir, 'index.html'), 'utf8');
            expect(html).toContain('id="root"');
            expect(html).toContain(`${name}-bundle.js`);
        }
        expect(fs.readFileSync(path.join(target, 'LICENSE'), 'utf8')).toBe('LICENSE');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
