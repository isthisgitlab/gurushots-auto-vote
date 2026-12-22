import { generateKeyPairSync, sign, webcrypto } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import {
    createBookmarkletBootstrap,
    signBookmarkletManifest,
    verifyBookmarkletManifest,
} from '../../scripts/bookmarklet-update';

const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const payload = { channel: 'dev', loader: 'loader.js', integrity: `sha384-${'A'.repeat(64)}` } as const;
const origin = 'http://127.0.0.1:17837/';
const productionAssets = Object.fromEntries(
    [
        '1.2.3/loader.js',
        '1.2.3/remote/index.html',
        '1.2.3/remote/bookmarkletPanel-bundle.js',
        '1.2.3/remote/styles.css',
        '1.2.3/remote/THIRD_PARTY_NOTICES.txt',
        '1.2.3/control/index.html',
        '1.2.3/control/bookmarkletControl-bundle.js',
        '1.2.3/control/styles.css',
        '1.2.3/control/THIRD_PARTY_NOTICES.txt',
        '1.2.3/LICENSE',
        '1.2.3/NOTICE',
        'privacy.html',
        'privacy.lv.html',
    ].map((name) => [name, payload.integrity]),
);

test('signs and verifies exact manifest bytes', () => {
    const manifest = signBookmarkletManifest(keys.privateKey, payload);
    expect(verifyBookmarkletManifest(keys.publicKey, manifest)).toEqual(payload);
    expect(() => verifyBookmarkletManifest(other.publicKey, manifest)).toThrow('signature');
    const envelope: unknown = JSON.parse(manifest);
    if (
        !envelope ||
        typeof envelope !== 'object' ||
        !('signature' in envelope) ||
        typeof envelope.signature !== 'string'
    )
        throw new Error('Invalid test manifest');
    const altered = {
        payload: Buffer.from(JSON.stringify({ ...payload, loader: '../loader.js' })).toString('base64url'),
        signature: envelope.signature,
    };
    expect(() => verifyBookmarkletManifest(keys.publicKey, JSON.stringify(altered))).toThrow('signature');
    expect(() => signBookmarkletManifest(keys.privateKey, { ...payload, loader: '../loader.js' })).toThrow();
});

test('bootstrap checks origin and signature before loading with SRI', async () => {
    const script = createBookmarkletBootstrap({ channel: 'dev', origin, publicKey: keys.publicKey });
    expect(script.equals(createBookmarkletBootstrap({ channel: 'dev', origin, publicKey: keys.publicKey }))).toBe(true);
    const manifest = signBookmarkletManifest(keys.privateKey, payload);
    const loaded = Promise.withResolvers<string>();
    const append = jest.fn(() => loaded.resolve('loaded'));
    const fetchManifest = jest.fn(async () => ({ ok: true, json: async (): Promise<unknown> => JSON.parse(manifest) }));
    const alert = jest.fn((message: string) => loaded.resolve(message));
    const window = { top: null as object | null };
    window.top = window;
    const context = {
        window,
        location: { origin: 'https://gurushots.com' },
        fetch: fetchManifest,
        crypto: webcrypto,
        URL,
        AbortSignal,
        TextDecoder,
        atob,
        alert,
        document: { createElement: () => ({}), head: { appendChild: append } },
    };
    runInNewContext(script.toString(), context);
    expect(await loaded.promise).toBe('loaded');
    expect(fetchManifest).toHaveBeenCalledWith(
        new URL('manifest.json', origin),
        expect.objectContaining({
            cache: 'no-store',
            credentials: 'omit',
            redirect: 'error',
            referrerPolicy: 'no-referrer',
            mode: 'cors',
            signal: expect.any(AbortSignal),
        }),
    );
    expect(append).toHaveBeenCalledWith(
        expect.objectContaining({
            src: `${origin}loader.js`,
            integrity: payload.integrity,
            crossOrigin: 'anonymous',
            referrerPolicy: 'no-referrer',
        }),
    );
    expect(alert).not.toHaveBeenCalled();
    append.mockClear();
    fetchManifest.mockClear();
    const rejected = Promise.withResolvers<string>();
    alert.mockImplementationOnce((message) => rejected.resolve(message));
    context.location.origin = 'https://example.com';
    runInNewContext(script.toString(), context);
    expect(await rejected.promise).toContain('GuruShots');
    expect(fetchManifest).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalled();
});

test('requires production identity and binds the loader digest', () => {
    const production = {
        channel: 'production' as const,
        loader: '1.2.3/loader.js',
        integrity: payload.integrity,
        tag: 'v1.2.3',
        commit: 'a'.repeat(40),
        assets: productionAssets,
    };
    expect(verifyBookmarkletManifest(keys.publicKey, signBookmarkletManifest(keys.privateKey, production))).toEqual(
        production,
    );
    expect(() => signBookmarkletManifest(keys.privateKey, { ...production, tag: 'v1.2.4' })).toThrow();
    expect(() => signBookmarkletManifest(keys.privateKey, { ...production, assets: {} })).toThrow();
    expect(() => signBookmarkletManifest(keys.privateKey, { ...production, loader: '../loader.js' })).toThrow();
    expect(() =>
        createBookmarkletBootstrap({ channel: 'dev', origin: 'https://example.com/', publicKey: keys.publicKey }),
    ).toThrow();
});

const production = {
    channel: 'production',
    loader: '1.2.3/loader.js',
    integrity: payload.integrity,
    tag: 'v1.2.3',
    commit: 'a'.repeat(40),
    assets: productionAssets,
};
const signedBytes = (bytes: Buffer): string =>
    JSON.stringify({
        payload: bytes.toString('base64url'),
        signature: sign('sha256', bytes, { key: keys.privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url'),
    });
const signedValue = (value: object | string | number | null): string => signedBytes(Buffer.from(JSON.stringify(value)));

test('rejects malformed envelopes and invalid keys', () => {
    const invalidEnvelopes = [
        null,
        [],
        1,
        {},
        { payload: 1, signature: 'a' },
        { payload: 'a', signature: 1 },
        { payload: '!', signature: 'a' },
        { payload: 'a', signature: '!' },
        { payload: 'a', signature: 'a' },
    ];
    for (const envelope of invalidEnvelopes)
        expect(() => verifyBookmarkletManifest(keys.publicKey, JSON.stringify(envelope))).toThrow();
    const wrongCurve = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    expect(() => signBookmarkletManifest(wrongCurve.privateKey, payload)).toThrow('Invalid private key');
    expect(() => verifyBookmarkletManifest(wrongCurve.publicKey, '{}')).toThrow('Invalid public key');
    expect(() => createBookmarkletBootstrap({ channel: 'dev', origin, publicKey: wrongCurve.publicKey })).toThrow(
        'Invalid public key',
    );
    const privatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
    const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' });
    expect(verifyBookmarkletManifest(publicPem, signBookmarkletManifest(privatePem, payload))).toEqual(payload);
    expect(createBookmarkletBootstrap({ channel: 'dev', origin, publicKey: publicPem })).toEqual(
        createBookmarkletBootstrap({ channel: 'dev', origin, publicKey: keys.publicKey }),
    );
});

test('rejects malformed signed payloads at the codec boundary', () => {
    const invalid = [
        null,
        [],
        1,
        {},
        { ...payload, integrity: 1 },
        { ...payload, integrity: 'bad' },
        { ...payload, extra: true },
        { ...payload, loader: 'other.js' },
        { ...production, channel: 'other' },
        { ...production, loader: 1 },
        { ...production, loader: 'bad' },
        { ...production, tag: 1 },
        { ...production, tag: 'v1.2.4' },
        { ...production, commit: 1 },
        { ...production, commit: 'bad' },
        { ...production, assets: null },
        { ...production, assets: 'x' },
        { ...production, assets: [] },
        { ...production, extra: true },
        { ...production, assets: {} },
        { ...production, assets: { '1.2.3/loader.js': payload.integrity } },
        { ...production, assets: { ...production.assets, 'bad?': payload.integrity } },
        { ...production, assets: { ...production.assets, '../bad': payload.integrity } },
        { ...production, assets: { ...production.assets, other: 'bad' } },
    ];
    for (const value of invalid) expect(() => verifyBookmarkletManifest(keys.publicKey, signedValue(value))).toThrow();
    expect(verifyBookmarkletManifest(keys.publicKey, signedValue(production))).toEqual(production);
});

test('rejects invalid UTF-8 even in a superseded duplicate field', () => {
    const bytes = Buffer.concat([
        Buffer.from('{"channel":"'),
        Buffer.from([255]),
        Buffer.from(`","channel":"dev","loader":"loader.js","integrity":"${payload.integrity}"}`),
    ]);
    expect(() => verifyBookmarkletManifest(keys.publicKey, signedBytes(bytes))).toThrow();
});

test('rejects invalid bootstrap base URLs', () => {
    for (const bad of [
        'http://127.0.0.1:17837',
        'http://127.0.0.1:17838/',
        'http://user@127.0.0.1:17837/',
        'http://127.0.0.1:17837/?q=1',
        'http://127.0.0.1:17837/#x',
    ])
        expect(() => createBookmarkletBootstrap({ channel: 'dev', origin: bad, publicKey: keys.publicKey })).toThrow();
    expect(() =>
        createBookmarkletBootstrap({ channel: 'production', origin: 'http://example.com/', publicKey: keys.publicKey }),
    ).toThrow();
    expect(
        createBookmarkletBootstrap({
            channel: 'production',
            origin: 'https://example.com/bookmarklet/',
            publicKey: keys.publicKey,
        }),
    ).toBeInstanceOf(Buffer);
});

test('browser bootstrap rejects bad envelopes, signatures, channels and framed launches', async () => {
    const script = createBookmarkletBootstrap({ channel: 'dev', origin, publicKey: keys.publicKey });
    const run = async (
        manifest: unknown,
        framed = false,
        ok = true,
        channel: 'dev' | 'production' = 'dev',
    ): Promise<{ message: string; fetched: boolean }> => {
        let fetched = false;
        let complete: (message: string) => void = () => {};
        const done = new Promise<string>((resolve) => {
            complete = resolve;
        });
        const window = { top: null as object | null };
        window.top = framed ? {} : window;
        const context = {
            window,
            location: { origin: 'https://gurushots.com' },
            crypto: webcrypto,
            URL,
            AbortSignal,
            TextDecoder,
            atob,
            fetch: async () => {
                fetched = true;
                return { ok, json: async () => manifest };
            },
            alert: (message: string) => complete(message),
            document: { createElement: () => ({}), head: { appendChild: () => complete('loaded') } },
        };
        runInNewContext(
            (channel === 'production'
                ? createBookmarkletBootstrap({
                      channel,
                      origin: 'https://example.com/bookmarklet/',
                      publicKey: keys.publicKey,
                  })
                : script
            ).toString(),
            context,
        );
        return { message: await done, fetched };
    };
    const valid: unknown = JSON.parse(signBookmarkletManifest(keys.privateKey, payload));
    expect(await run(valid)).toEqual({ message: 'loaded', fetched: true });
    expect((await run(valid, true)).fetched).toBe(false);
    expect((await run(valid, false, false)).message).toContain('Could not load the update manifest');
    expect((await run(null)).message).toContain('Invalid update manifest');
    expect((await run({ payload: 'AA', signature: 'AA' })).message).toContain('signature');
    const wrongKey: unknown = JSON.parse(signBookmarkletManifest(other.privateKey, payload));
    expect((await run(wrongKey)).message).toContain('signature');
    const wrongChannel: unknown = JSON.parse(
        signBookmarkletManifest(keys.privateKey, { ...production, channel: 'production' }),
    );
    expect((await run(wrongChannel)).message).toContain('channel');
    expect((await run(wrongChannel, false, true, 'production')).message).toBe('loaded');
    const incomplete: unknown = JSON.parse(
        signedValue({ ...production, assets: { '1.2.3/loader.js': payload.integrity } }),
    );
    expect((await run(incomplete, false, true, 'production')).message).toContain('Invalid asset inventory');
    const malformed: unknown = JSON.parse(signedValue({ ...payload, loader: '../loader.js' }));
    expect((await run(malformed)).message).toContain('Invalid dev manifest');
    const invalidUtf8 = Buffer.concat([
        Buffer.from('{"channel":"'),
        Buffer.from([255]),
        Buffer.from(`","channel":"dev","loader":"loader.js","integrity":"${payload.integrity}"}`),
    ]);
    const invalidEnvelope: unknown = JSON.parse(signedBytes(invalidUtf8));
    expect((await run(invalidEnvelope)).message).toContain('Could not start the bookmarklet');
});
