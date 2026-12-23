jest.unmock('node:fs');
jest.unmock('node:path');

jest.mock('../../scripts/fetch-vision-model', () => ({
    __esModule: true,
    FILES: [['model', 'config.json', 'unused']],
    ensureVisionModel: jest.fn(),
}));

jest.mock('../../scripts/lib/build-paths', () => {
    const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const os = jest.requireActual<typeof import('node:os')>('node:os');
    const path = jest.requireActual<typeof import('node:path')>('node:path');
    return { OUT_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'bookmarklet-model-output-')) };
});

jest.mock('node:module', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('node:module')>('node:module'),
    createRequire: jest.fn(),
}));

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ensureVisionModel } from '../../scripts/fetch-vision-model';
import { modelAssetsDir, prepareBookmarkletModel } from '../../scripts/lib/bookmarklet-model';

let fixture: string;
const files = ['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'];

beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bookmarklet-model-input-'));
    fs.writeFileSync(path.join(fixture, 'config.json'), 'model');
    for (const name of files) fs.writeFileSync(path.join(fixture, name), name);
    jest.mocked(ensureVisionModel).mockResolvedValue(fixture);
    const resolver = jest.requireActual<typeof import('node:module')>('node:module').createRequire(__filename);
    resolver.resolve = Object.assign(jest.fn().mockReturnValue(path.join(fixture, 'ort.js')), {
        paths: require.resolve.paths,
    });
    jest.mocked(createRequire).mockReturnValue(resolver);
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(fixture, { recursive: true, force: true });
    fs.rmSync(modelAssetsDir, { recursive: true, force: true });
});

afterAll(() => fs.rmSync(path.dirname(modelAssetsDir), { recursive: true, force: true }));

test('stages the synthetic assets under their manifest digest', async () => {
    const result = await prepareBookmarkletModel();
    const expected = Object.fromEntries(
        [['vision-model/config.json', 'model'], ...files.map((name) => [name, name])].map(([name, value]) => [
            name,
            { sha256: createHash('sha256').update(value).digest('hex'), size: Buffer.byteLength(value) },
        ]),
    );
    const digest = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
    expect(result).toEqual({ directory: `model/${digest}/`, manifest: expected });
    expect(JSON.parse(fs.readFileSync(path.join(modelAssetsDir, 'current.json'), 'utf8'))).toEqual(result);
    expect(fs.readFileSync(path.join(modelAssetsDir, digest, 'vision-model/config.json'), 'utf8')).toBe('model');
    for (const name of files) expect(fs.readFileSync(path.join(modelAssetsDir, digest, name), 'utf8')).toBe(name);
});

test.each(['different length', 'other'])('rejects a copied asset changed to %s', async (replacement) => {
    const copy = fs.copyFileSync;
    jest.spyOn(fs, 'copyFileSync').mockImplementationOnce((source, dest) => {
        copy(source, dest);
        fs.writeFileSync(dest, replacement);
    });
    await expect(prepareBookmarkletModel()).rejects.toThrow(
        'Bookmarklet model asset changed: vision-model/config.json',
    );
    expect(fs.existsSync(path.join(modelAssetsDir, 'current.json'))).toBe(false);
});
