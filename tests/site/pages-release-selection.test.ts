jest.unmock('fs');
jest.unmock('path');
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.resolve(__dirname, '../../.github/scripts/select-pages-release.sh');
test('selects the latest published master ancestor and its previous bookmarklet release', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-release-'));
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
    const commit = (name: string) => {
        fs.writeFileSync(path.join(root, 'marker'), name);
        git('add', '.');
        git('commit', '-m', name);
        git('tag', name);
    };
    try {
        git('init');
        git('config', 'user.email', 'test@example.invalid');
        git('config', 'user.name', 'Test');
        fs.mkdirSync(path.join(root, 'scripts', 'build-site'), { recursive: true });
        fs.writeFileSync(path.join(root, 'scripts', 'build-site', 'bookmarklet.ts'), 'test');
        commit('v1.0.0');
        commit('v2.0.0');
        commit('v3.0.0');
        commit('v4.0.0');
        commit('v5.0.0');
        const releases = path.join(root, 'releases.json');
        fs.writeFileSync(
            releases,
            JSON.stringify([
                [
                    { tag_name: 'v1.0.0', draft: false, prerelease: false, published_at: '2024-01-01' },
                    { tag_name: 'v2.0.0', draft: false, prerelease: false, published_at: '2024-02-01' },
                    { tag_name: 'v3.0.0', draft: true, prerelease: false, published_at: '2024-03-01' },
                    { tag_name: 'v4.0.0', draft: false, prerelease: true, published_at: '2024-04-01' },
                ],
            ]),
        );
        const select = (...args: string[]) =>
            execFileSync('bash', [script, releases, root, ...args], { encoding: 'utf8' }).trim();
        git('branch', 'v4.0.0', 'v1.0.0');
        expect(select('master')).toBe(`v4.0.0\t${git('rev-parse', 'refs/tags/v4.0.0^{commit}').toString().trim()}`);
        expect(select('previous', 'v4.0.0')).toBe(
            `v2.0.0\t${git('rev-parse', 'refs/tags/v2.0.0^{commit}').toString().trim()}`,
        );
        fs.writeFileSync(releases, '{}');
        expect(() => select('master')).toThrow();
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
