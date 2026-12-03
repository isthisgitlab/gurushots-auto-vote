import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { version } from '../package.json';
import { runIfMain } from './lib/run-if-main';

const manifestFile = z.looseObject({ url: z.string(), size: z.number(), sha512: z.string() });
const updateManifest = z.looseObject({
    version: z.string(),
    files: z.tuple([manifestFile]),
    path: z.string(),
    sha512: z.string(),
});

const describeFile = (directory: string, url: string) => {
    const bytes = readFileSync(join(directory, url));
    if (bytes.length === 0) throw new Error(`The macOS release file ${url} is empty.`);
    return { url, size: bytes.length, sha512: createHash('sha512').update(bytes).digest('base64') };
};

const prepareMacReleaseAssets = (buildDirectory: string, buildVersion: string): void => {
    const manifests = [
        { directory: buildDirectory, name: 'latest-mac.yml', suffix: '' },
        { directory: join(buildDirectory, 'lite'), name: 'lite-mac.yml', suffix: '-lite' },
    ];
    const prepared = manifests.map(({ directory, name, suffix }) => {
        const cli = `gurucli-v${buildVersion}-mac${suffix}`;
        const cliFile = statSync(join(buildDirectory, 'cli', cli));
        if (!cliFile.isFile() || cliFile.size === 0) {
            throw new Error(`The macOS release file ${cli} is missing or empty.`);
        }
        const manifestPath = join(directory, name);
        const manifest = updateManifest.parse(parse(readFileSync(manifestPath, 'utf8')));
        const base = `GuruShotsAutoVote-v${buildVersion}-arm64${suffix}`;
        const dmg = describeFile(directory, `${base}.dmg`);
        const zip = describeFile(directory, `${base}.app.zip`);
        const [listedDmg] = manifest.files;
        if (
            manifest.version !== buildVersion ||
            manifest.path !== dmg.url ||
            manifest.sha512 !== dmg.sha512 ||
            listedDmg.url !== dmg.url ||
            listedDmg.size !== dmg.size ||
            listedDmg.sha512 !== dmg.sha512
        ) {
            throw new Error(`The macOS manifest ${name} does not match ${dmg.url}.`);
        }
        // The workflow creates the symlink-preserving ZIP after electron-builder writes the manifest.
        return { manifestPath, content: stringify({ ...manifest, files: [listedDmg, zip] }) };
    });
    for (const { manifestPath, content } of prepared) writeFileSync(manifestPath, content);
};

const main = () => prepareMacReleaseAssets('build', version);

runIfMain(require.main, module, main);

export { main, prepareMacReleaseAssets };
