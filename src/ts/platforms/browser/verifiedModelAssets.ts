export type ModelAssetManifest = Readonly<Record<string, { sha256: string; size: number }>>;
import type { TransformersModule } from '../../core/types/vision';

const DEV_ORIGIN = 'http://127.0.0.1:17837';
const MODEL_PATH = 'bookmarklet-model://verified/';

/** Read only staged assets listed in the loader's trusted manifest. */
export function createVerifiedModelAssetReader(
    base: URL,
    manifest: ModelAssetManifest,
    fetchAsset: typeof fetch = fetch,
    digest: (bytes: ArrayBuffer) => Promise<ArrayBuffer> = (bytes) => crypto.subtle.digest('SHA-256', bytes),
    devOrigin?: string,
): (name: string) => Promise<Response> {
    if (
        (base.protocol !== 'https:' && !(devOrigin === DEV_ORIGIN && base.origin === DEV_ORIGIN)) ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        !base.pathname.endsWith('/')
    )
        throw new Error('Model asset base is invalid');
    const root = new URL(base.href);
    return async (name) => {
        if (
            !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name) ||
            name.split('/').some((part) => part === '.' || part === '..')
        )
            throw new Error('Model asset name is invalid');
        if (!Object.hasOwn(manifest, name)) throw new Error('Model asset is not listed');
        const asset = manifest[name];
        if (!asset || !/^[0-9a-f]{64}$/.test(asset.sha256) || !Number.isSafeInteger(asset.size) || asset.size < 1)
            throw new Error('Model asset manifest is invalid');
        const { sha256, size } = asset;
        const response = await fetchAsset(new URL(name, root), {
            credentials: 'omit',
            redirect: 'error',
            referrerPolicy: 'no-referrer',
        });
        if (!response.ok || !response.body) throw new Error('Model asset download failed');
        const reader = response.body.getReader();
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let length = 0;
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                length += value.byteLength;
                if (length > size) throw new Error('Model asset size mismatch');
                chunks.push(new Uint8Array(value));
            }
        } finally {
            reader.cancel().catch(() => undefined);
            reader.releaseLock();
        }
        if (length !== size) throw new Error('Model asset size mismatch');
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.byteLength;
        }
        const actual = [...new Uint8Array(await digest(bytes.buffer))]
            .map((byte) => byte.toString(16).padStart(2, '0'))
            .join('');
        if (actual !== sha256) throw new Error('Model asset digest mismatch');
        return new Response(bytes);
    };
}

/** Configure the browser runtime to consume only the verified staged bytes. */
export function createVerifiedModelConfigurator(base: URL, manifest: ModelAssetManifest, devOrigin?: string) {
    const fetchAsset = globalThis.fetch.bind(globalThis);
    const read = createVerifiedModelAssetReader(base, manifest, fetchAsset, undefined, devOrigin);
    let moduleUrl: string | null = null;
    return {
        configure: async (env: TransformersModule['env']): Promise<void> => {
            const backend = env.backends.onnx.wasm;
            if (!backend) throw new Error('Model runtime is unavailable');
            const [module, wasm] = await Promise.all([
                read('ort-wasm-simd-threaded.asyncify.mjs'),
                read('ort-wasm-simd-threaded.asyncify.wasm'),
            ]);
            const moduleBlob = new Blob([await module.arrayBuffer()], { type: 'text/javascript' });
            const wasmBytes = new Uint8Array(await wasm.arrayBuffer());
            if (moduleUrl) URL.revokeObjectURL(moduleUrl);
            moduleUrl = URL.createObjectURL(moduleBlob);
            env.allowRemoteModels = false;
            env.allowLocalModels = true;
            env.localModelPath = MODEL_PATH;
            env.useFS = false;
            env.useFSCache = false;
            env.useBrowserCache = false;
            env.useCustomCache = false;
            env.experimental_useCrossOriginStorage = false;
            // Transformers treats cache errors as misses. Route model reads through its fetch port so verification
            // failures cannot fall through to a network request for the same file.
            env.fetch = async (input: string | URL, init?: RequestInit): Promise<Response> => {
                const url = String(input);
                return url.startsWith(MODEL_PATH) ? read(url.slice(MODEL_PATH.length)) : fetchAsset(input, init);
            };
            backend.wasmBinary = wasmBytes;
            backend.wasmPaths = { mjs: moduleUrl };
        },
        dispose: (): void => {
            if (moduleUrl) URL.revokeObjectURL(moduleUrl);
            moduleUrl = null;
        },
    };
}
