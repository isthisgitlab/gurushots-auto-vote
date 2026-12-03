import { createHash } from 'node:crypto';
import { version } from '../../package.json';
import { prepareMacReleaseAssets, main } from '../../scripts/mac-release-assets';
import { parse, stringify } from 'yaml';

jest.unmock('node:fs');
jest.unmock('fs');

const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
const os = jest.requireActual<typeof import('node:os')>('node:os');
const path = jest.requireActual<typeof import('node:path')>('node:path');

const fileInfo = (url: string, contents: string) => ({
    url,
    size: Buffer.byteLength(contents),
    sha512: createHash('sha512').update(contents).digest('base64'),
});

describe('macOS release assets', () => {
    let workspace: string;
    let build: string;
    const tag = `v${version}`;
    const base = `GuruShotsAutoVote-${tag}-arm64`;
    const dma = fileInfo(`${base}.dmg`, 'full installer');
    const zip = fileInfo(`${base}.app.zip`, 'full bundle');
    const liteDmg = fileInfo(`${base}-lite.dmg`, 'lite installer');
    const liteZip = fileInfo(`${base}-lite.app.zip`, 'lite bundle');
    const manifest = { version, path: dma.url, sha512: dma.sha512, files: [dma] };

    beforeEach(() => {
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'mac-release-'));
        build = path.join(workspace, 'build');
        fs.mkdirSync(path.join(build, 'lite'), { recursive: true });
        fs.mkdirSync(path.join(build, 'cli'));
        fs.writeFileSync(path.join(build, dma.url), 'full installer');
        fs.writeFileSync(path.join(build, zip.url), 'full bundle');
        fs.writeFileSync(path.join(build, 'lite', liteDmg.url), 'lite installer');
        fs.writeFileSync(path.join(build, 'lite', liteZip.url), 'lite bundle');
        fs.writeFileSync(path.join(build, 'cli', `gurucli-${tag}-mac`), 'full cli');
        fs.writeFileSync(path.join(build, 'cli', `gurucli-${tag}-mac-lite`), 'lite cli');
        fs.writeFileSync(path.join(build, 'latest-mac.yml'), stringify(manifest));
        fs.writeFileSync(
            path.join(build, 'lite', 'lite-mac.yml'),
            stringify({ version, path: liteDmg.url, sha512: liteDmg.sha512, files: [liteDmg] }),
        );
    });

    afterEach(() => fs.rmSync(workspace, { recursive: true, force: true }));

    it('adds the expected ZIP and digest to both updater manifests', () => {
        const previous = process.cwd();
        try {
            process.chdir(workspace);
            main();
        } finally {
            process.chdir(previous);
        }
        expect(parse(fs.readFileSync(path.join(build, 'latest-mac.yml'), 'utf8'))).toEqual({
            ...manifest,
            files: [dma, zip],
        });
        expect(parse(fs.readFileSync(path.join(build, 'lite', 'lite-mac.yml'), 'utf8'))).toMatchObject({
            files: [liteDmg, liteZip],
        });
    });

    it.each([
        { version: '0.0.0' },
        { path: 'wrong.dmg' },
        { sha512: 'wrong' },
        { files: [{ ...dma, url: 'wrong.dmg' }] },
        { files: [{ ...dma, size: 0 }] },
        { files: [{ ...dma, sha512: 'wrong' }] },
    ])('rejects a manifest that does not match the installer (%j)', (invalid) => {
        fs.writeFileSync(path.join(build, 'latest-mac.yml'), stringify({ ...manifest, ...invalid }));
        expect(() => prepareMacReleaseAssets(build, version)).toThrow('does not match');
    });

    it('fails before changing either manifest when the lite ZIP is empty', () => {
        fs.writeFileSync(path.join(build, 'lite', liteZip.url), '');
        expect(() => prepareMacReleaseAssets(build, version)).toThrow('is empty');
        expect(parse(fs.readFileSync(path.join(build, 'latest-mac.yml'), 'utf8'))).toEqual(manifest);
    });

    it.each([false, true])('rejects an empty CLI entry or a directory (%s)', (directory) => {
        const cli = path.join(build, 'cli', `gurucli-${tag}-mac`);
        fs.unlinkSync(cli);
        if (directory) fs.mkdirSync(cli);
        else fs.writeFileSync(cli, '');
        expect(() => prepareMacReleaseAssets(build, version)).toThrow('missing or empty');
    });
});
