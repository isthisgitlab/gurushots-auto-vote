import { createHash } from 'node:crypto';
import {
    createVerifiedModelAssetReader,
    createVerifiedModelConfigurator,
} from '../../../src/ts/platforms/browser/verifiedModelAssets';
import type { TransformersModule } from '../../../src/ts/core/types/vision';
import { invalid } from '../../helpers/invalid';

const base = new URL('https://assets.example/model/');
const manifest = { 'vision-model/config.json': { sha256: '01'.repeat(32), size: 3 } };
const digest = async (): Promise<ArrayBuffer> => new Uint8Array(32).fill(1).buffer;

test('reads only a listed asset and verifies its bytes', async () => {
    const fetchAsset = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValue(new Response('abc'));
    const read = createVerifiedModelAssetReader(base, manifest, fetchAsset, digest);
    expect(await (await read('vision-model/config.json')).text()).toBe('abc');
    expect(fetchAsset).toHaveBeenCalledWith(new URL('vision-model/config.json', base), {
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
    });
    await expect(read('../config.json')).rejects.toThrow();
    await expect(read('unlisted')).rejects.toThrow();
    expect(fetchAsset).toHaveBeenCalledTimes(1);
});

test('rejects altered, truncated and oversized assets', async () => {
    const fetchAsset = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValueOnce(new Response('abc'))
        .mockResolvedValueOnce(new Response('ab'))
        .mockResolvedValueOnce(new Response('abcd'));
    const read = createVerifiedModelAssetReader(base, manifest, fetchAsset, async () => new Uint8Array(32).buffer);
    await expect(read('vision-model/config.json')).rejects.toThrow('digest');
    await expect(read('vision-model/config.json')).rejects.toThrow('size');
    await expect(read('vision-model/config.json')).rejects.toThrow('size');
});

test('allows HTTP only for the explicitly enabled fixed Dev origin', () => {
    const dev = 'http://127.0.0.1:17837';
    const local = new URL('/model/', dev);
    expect(() => createVerifiedModelAssetReader(local, manifest)).toThrow('base');
    expect(() => createVerifiedModelAssetReader(local, manifest, undefined, digest, dev)).not.toThrow();
    expect(() =>
        createVerifiedModelAssetReader(new URL('http://127.0.0.1:17838/model/'), manifest, undefined, digest, dev),
    ).toThrow('base');
});

test('configures verified model and runtime bytes without a cache fallback', async () => {
    const files: Record<string, string> = {
        'ort-wasm-simd-threaded.asyncify.mjs': 'module',
        'ort-wasm-simd-threaded.asyncify.wasm': 'wasm',
        'vision-model/config.json': 'config',
    };
    const pins = Object.fromEntries(
        Object.entries(files).map(([name, value]) => [
            name,
            {
                size: value.length,
                sha256: createHash('sha256').update(value).digest('hex'),
            },
        ]),
    );
    const fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = new URL(String(input));
        return new Response(files[url.pathname.slice(base.pathname.length)] ?? '', { status: 200 });
    });
    const config = createVerifiedModelConfigurator(base, pins);
    const env = invalid<TransformersModule['env']>({ backends: { onnx: { wasm: {} } } });
    try {
        await config.configure(env);
        await config.configure(env);
        expect(env.useCustomCache).toBe(false);
        expect(env.allowRemoteModels).toBe(false);
        await env.fetch('https://assets.example/external');
        expect(await ((await env.fetch(`${env.localModelPath}vision-model/config.json`)) as Response).text()).toBe(
            'config',
        );
        await expect(env.fetch(`${env.localModelPath}missing`)).rejects.toThrow('not listed');
        files['vision-model/config.json'] = 'alter!';
        await expect(env.fetch(`${env.localModelPath}vision-model/config.json`)).rejects.toThrow('digest');
        expect(fetchSpy.mock.calls.map(([url]) => String(url))).not.toContain(`${env.localModelPath}missing`);
        expect(env.backends.onnx.wasm?.wasmBinary).toEqual(new TextEncoder().encode('wasm'));
    } finally {
        config.dispose();
        fetchSpy.mockRestore();
    }
});

test.each([
    { sha256: 'bad', size: 3 },
    { sha256: '01'.repeat(32), size: 0 },
    { sha256: '01'.repeat(32), size: 1.5 },
])('rejects invalid manifest entries before fetching', async (entry) => {
    const fetchAsset = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
    const read = createVerifiedModelAssetReader(base, { asset: entry }, fetchAsset, digest);
    await expect(read('asset')).rejects.toThrow('manifest');
    expect(fetchAsset).not.toHaveBeenCalled();
});

test('rejects failed and bodyless downloads', async () => {
    const fetchAsset = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValueOnce(new Response('error', { status: 500 }))
        .mockResolvedValueOnce(new Response(null));
    const read = createVerifiedModelAssetReader(base, manifest, fetchAsset, digest);
    await expect(read('vision-model/config.json')).rejects.toThrow('download');
    await expect(read('vision-model/config.json')).rejects.toThrow('download');
});

test('requires a runtime backend', async () => {
    const config = createVerifiedModelConfigurator(base, manifest);
    const env = invalid<TransformersModule['env']>({ backends: { onnx: {} } });
    await expect(config.configure(env)).rejects.toThrow('runtime');
    config.dispose();
});

test('releases the asset reader when cancellation rejects', async () => {
    const cancel = jest.fn().mockRejectedValue(new Error('cancel failed'));
    const releaseLock = jest.fn();
    const reader = {
        read: jest
            .fn()
            .mockResolvedValueOnce({ done: false, value: new Uint8Array([97, 98, 99]) })
            .mockResolvedValueOnce({ done: true }),
        cancel,
        releaseLock,
    };
    const fetchAsset = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValue(invalid<Response>({ ok: true, body: { getReader: () => reader } }));
    const read = createVerifiedModelAssetReader(base, manifest, fetchAsset, digest);
    expect(await (await read('vision-model/config.json')).text()).toBe('abc');
    expect(cancel).toHaveBeenCalled();
    expect(releaseLock).toHaveBeenCalled();
});
