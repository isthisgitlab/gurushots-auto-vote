import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { ensureVisionModel, FILES } from '../fetch-vision-model';
import { OUT_DIR } from './build-paths';

const modelAssetsDir = path.join(OUT_DIR, 'bookmarklet-model');

const prepareBookmarkletModel = async () => {
    const model = await ensureVisionModel();
    const ort = createRequire(require.resolve('@huggingface/transformers')).resolve('onnxruntime-web/webgpu');
    const sources = [
        ...FILES.map(([, name]) => [`vision-model/${name}`, path.join(model, name)] as const),
        ...['ort-wasm-simd-threaded.asyncify.mjs', 'ort-wasm-simd-threaded.asyncify.wasm'].map(
            (name) => [name, path.join(path.dirname(ort), name)] as const,
        ),
    ];
    const manifest: Record<string, { sha256: string; size: number }> = {};
    for (const [name, source] of sources) {
        const bytes = fs.readFileSync(source);
        manifest[name] = { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length };
    }
    const digest = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
    const directory = `model/${digest}/`;
    const target = path.join(modelAssetsDir, digest);
    fs.mkdirSync(target, { recursive: true });
    for (const [name, source] of sources) {
        const dest = path.join(target, name);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(source, dest);
        const bytes = fs.readFileSync(dest);
        if (
            bytes.length !== manifest[name].size ||
            createHash('sha256').update(bytes).digest('hex') !== manifest[name].sha256
        )
            throw new Error(`Bookmarklet model asset changed: ${name}`);
    }
    fs.writeFileSync(path.join(modelAssetsDir, 'current.json'), JSON.stringify({ directory, manifest }));
    return { directory, manifest };
};

export { modelAssetsDir, prepareBookmarkletModel };
