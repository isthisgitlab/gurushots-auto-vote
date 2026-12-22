jest.unmock('fs');
jest.unmock('node:fs');
jest.unmock('path');
jest.unmock('node:path');

jest.mock('node:child_process', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('node:child_process')>('node:child_process'),
    spawnSync: jest.fn(),
}));

jest.mock('../../scripts/bookmarklet-dev-key', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../scripts/bookmarklet-dev-key')>('../../scripts/bookmarklet-dev-key'),
}));

jest.mock('esbuild', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('esbuild')>('esbuild'),
    build: jest.fn(jest.requireActual<typeof import('esbuild')>('esbuild').build),
}));

import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, generateKeyPairSync } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import * as devKeys from '../../scripts/bookmarklet-dev-key';
import { loadDevKey } from '../../scripts/bookmarklet-dev-key';
import { verifyBookmarkletManifest } from '../../scripts/bookmarklet-update';
import os from 'node:os';
import { main, runCli, startBookmarkletDev } from '../../scripts/bookmarklet-dev';

jest.setTimeout(120000);

let fixture: string;
let keyPath: string;
beforeEach(() => {
    fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'bookmarklet-key-test-'));
    keyPath = path.join(fixture, 'key.pem');
});
afterEach(() => fs.rmSync(fixture, { recursive: true, force: true }));

test('serves only the development assets on the bound host', async () => {
    const { server, origin } = await startBookmarkletDev(keyPath);
    try {
        const installer = await fetch(origin);
        const html = await installer.text();
        const loader = await fetch(`${origin}/loader.js`);
        const bytes = Buffer.from(await loader.arrayBuffer());
        const bootstrap = Buffer.from(await (await fetch(`${origin}/bootstrap.js`)).arrayBuffer());
        expect(html).toContain(`sha384-${createHash('sha384').update(bootstrap).digest('base64')}`);
        const manifest = await (await fetch(`${origin}/manifest.json`)).text();
        expect(verifyBookmarkletManifest(createPublicKey(loadDevKey(keyPath)), manifest)).toEqual({
            channel: 'dev',
            loader: 'loader.js',
            integrity: `sha384-${createHash('sha384').update(bytes).digest('base64')}`,
        });
        expect(html).toContain('GuruShots Auto Vote (Dev)');
        expect(loader.headers.get('access-control-allow-origin')).toBe('https://gurushots.com');
        expect(loader.headers.get('cache-control')).toBe('no-store');
        const panel = await fetch(`${origin}/remote/`);
        expect(panel.headers.get('content-security-policy')).toContain('frame-ancestors https://gurushots.com');
        expect((await fetch(`${origin}/remote/bookmarkletPanel-bundle.js`)).status).toBe(200);
        expect((await fetch(`${origin}/remote/styles.css`)).status).toBe(200);
        expect((await fetch(`${origin}/control/`)).status).toBe(404);
        expect((await fetch(`${origin}/loader.js`, { method: 'HEAD' })).status).toBe(200);
        expect((await fetch(`${origin}/loader.js`, { method: 'POST' })).status).toBe(405);
        const status = await new Promise<number | undefined>((resolve, reject) => {
            http.get(`${origin}/loader.js`, { headers: { Host: 'evil.example' } }, (response) => {
                response.resume();
                resolve(response.statusCode);
            }).on('error', reject);
        });
        expect(status).toBe(400);
    } finally {
        await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    }
});

test('rejects startup when compilation fails', async () => {
    jest.mocked(build).mockRejectedValueOnce(new Error('build failed'));
    await expect(startBookmarkletDev(keyPath)).rejects.toThrow('build failed');
});

test('rejects startup when loader verification fails', async () => {
    const original = global.fetch;
    global.fetch = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValue(new Response('wrong'));
    try {
        await expect(startBookmarkletDev(keyPath)).rejects.toThrow('Loader verification failed');
    } finally {
        global.fetch = original;
    }
});

test.each([
    { platform: 'darwin', status: 0 },
    { platform: 'darwin', status: 1 },
    { platform: 'linux', status: 0 },
] as const)('handles the installer launch on $platform with exit status $status', async ({ platform, status }) => {
    const platformSpy = jest.spyOn(os, 'platform').mockReturnValue(platform);
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const launch = jest.mocked(spawnSync);
    launch.mockReturnValue({ pid: 1, output: [], stdout: '', stderr: '', status, signal: null });
    const keySpy = jest
        .spyOn(devKeys, 'loadDevKey')
        .mockImplementation(() =>
            jest.requireActual<typeof devKeys>('../../scripts/bookmarklet-dev-key').loadDevKey(keyPath),
        );
    const server = await main();
    try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected a TCP server address');
        const url = `http://127.0.0.1:${address.port}/`;
        if (platform === 'darwin') {
            expect(launch).toHaveBeenCalledWith('/usr/bin/open', ['-b', 'com.google.Chrome', url], { stdio: 'ignore' });
        } else {
            expect(launch).not.toHaveBeenCalled();
        }
        expect(log).toHaveBeenCalledWith(
            platform === 'darwin' && status === 0
                ? 'Opened the installer in Google Chrome.'
                : `Paste ${url} into Google Chrome.`,
        );
        expect(await (await fetch(url)).text()).toContain('GuruShots Auto Vote (Dev)');
    } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        launch.mockReset();
        log.mockRestore();
        platformSpy.mockRestore();
        keySpy.mockRestore();
    }
});

test('reports a startup error', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const keySpy = jest
        .spyOn(devKeys, 'loadDevKey')
        .mockImplementation(() =>
            jest.requireActual<typeof devKeys>('../../scripts/bookmarklet-dev-key').loadDevKey(keyPath),
        );
    const previous = process.exitCode;
    jest.mocked(build).mockRejectedValueOnce(new Error('build failed'));
    try {
        await runCli();
        expect(error).toHaveBeenCalledWith('build failed');
        expect(process.exitCode).toBe(1);
    } finally {
        process.exitCode = previous;
        keySpy.mockRestore();
        error.mockRestore();
    }
});

test.each([null, 'unexpected'])('rejects an invalid server address', async (address) => {
    const spy = jest.spyOn(http.Server.prototype, 'address').mockReturnValueOnce(address);
    try {
        await expect(startBookmarkletDev(keyPath)).rejects.toThrow('No server address');
    } finally {
        spy.mockRestore();
    }
});

test('rejects an unsuccessful loader response', async () => {
    const original = global.fetch;
    global.fetch = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValue(new Response('', { status: 500 }));
    try {
        await expect(startBookmarkletDev(keyPath)).rejects.toThrow('Loader verification failed');
    } finally {
        global.fetch = original;
    }
});

test('keeps the installer stable and changes the loader on restart', async () => {
    const first = await startBookmarkletDev(keyPath);
    const firstHtml = await (await fetch(first.origin)).text();
    const firstLoader = await (await fetch(`${first.origin}/loader.js`)).text();
    await new Promise<void>((resolve) => first.server.close(() => resolve()));
    const second = await startBookmarkletDev(keyPath);
    try {
        expect(await (await fetch(second.origin)).text()).toBe(firstHtml);
        expect(await (await fetch(`${second.origin}/loader.js`)).text()).not.toBe(firstLoader);
    } finally {
        await new Promise<void>((resolve) => second.server.close(() => resolve()));
    }
});

test('leaves a malformed key unchanged', () => {
    fs.writeFileSync(keyPath, 'invalid');
    expect(() => loadDevKey(keyPath)).toThrow('restore the saved key');
    expect(fs.readFileSync(keyPath, 'utf8')).toBe('invalid');
});

test('refuses an occupied port before building or launching Chrome', async () => {
    const listener = http.createServer((_req, res) => res.end('original'));
    await new Promise<void>((resolve) => listener.listen(17837, '127.0.0.1', resolve));
    jest.mocked(build).mockClear();
    jest.mocked(spawnSync).mockClear();
    try {
        await expect(main()).rejects.toThrow('127.0.0.1:17837');
        expect(jest.mocked(build)).not.toHaveBeenCalled();
        expect(jest.mocked(spawnSync)).not.toHaveBeenCalled();
        expect(fs.existsSync(keyPath)).toBe(false);
        const body = await new Promise<string>((resolve, reject) => {
            http.get('http://127.0.0.1:17837/', { agent: false }, (response) => {
                let text = '';
                response.on('data', (chunk: Buffer) => {
                    text += chunk.toString();
                });
                response.on('end', () => resolve(text));
            }).on('error', reject);
        });
        expect(body).toBe('original');
    } finally {
        await new Promise<void>((resolve) => listener.close(() => resolve()));
    }
});

test('preserves listen errors other than an occupied port', async () => {
    const failure = Object.assign(new Error('Cannot bind the loopback address'), { code: 'EADDRNOTAVAIL' });
    const listen = jest.spyOn(http.Server.prototype, 'listen').mockImplementationOnce(function (this: http.Server) {
        this.emit('error', failure);
        return this;
    });
    try {
        await expect(startBookmarkletDev(keyPath)).rejects.toBe(failure);
    } finally {
        listen.mockRestore();
    }
});

test('refuses a second server without changing the first', async () => {
    const first = await startBookmarkletDev(keyPath);
    const installer = await (await fetch(first.origin)).text();
    const otherKey = path.join(fixture, 'other.pem');
    jest.mocked(build).mockClear();
    try {
        await expect(startBookmarkletDev(otherKey)).rejects.toThrow('127.0.0.1:17837');
        expect(build).not.toHaveBeenCalled();
        expect(fs.existsSync(otherKey)).toBe(false);
        expect(await (await fetch(first.origin)).text()).toBe(installer);
    } finally {
        await new Promise<void>((resolve) => first.server.close(() => resolve()));
    }
});

test('creates a private persistent P-256 key', () => {
    const first = loadDevKey(keyPath);
    const second = loadDevKey(keyPath);
    expect(createPublicKey(first).export({ type: 'spki', format: 'pem' })).toBe(
        createPublicKey(second).export({ type: 'spki', format: 'pem' }),
    );
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
});

test('rejects a symbolic link without changing the link or target', () => {
    const target = path.join(fixture, 'target.pem');
    loadDevKey(target);
    const original = fs.readFileSync(target);
    fs.symlinkSync(target, keyPath);
    expect(() => loadDevKey(keyPath)).toThrow('file type');
    expect(fs.lstatSync(keyPath).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target)).toEqual(original);
});

test('rejects a non-regular key without changing it', () => {
    fs.mkdirSync(keyPath);
    expect(() => loadDevKey(keyPath)).toThrow('file type');
    expect(fs.statSync(keyPath).isDirectory()).toBe(true);
});

test('rejects group and world permissions on POSIX without changing the key', () => {
    if (process.platform === 'win32') return;
    loadDevKey(keyPath);
    const original = fs.readFileSync(keyPath);
    for (const mode of [0o640, 0o604]) {
        fs.chmodSync(keyPath, mode);
        expect(() => loadDevKey(keyPath)).toThrow('permissions');
        expect(fs.readFileSync(keyPath)).toEqual(original);
        expect(fs.statSync(keyPath).mode & 0o777).toBe(mode);
    }
    fs.chmodSync(keyPath, 0o600);
    expect(() => loadDevKey(keyPath)).not.toThrow();
});

test('uses the key in the user home directory by default', () => {
    const home = jest.spyOn(os, 'homedir').mockReturnValue(fixture);
    try {
        expect(devKeys.devKeyPath()).toBe(path.join(fixture, '.gurushots-auto-vote', 'bookmarklet-dev-key.pem'));
        expect(loadDevKey().asymmetricKeyType).toBe('ec');
    } finally {
        home.mockRestore();
    }
});

test('handles concurrent key creation without replacing the existing key', () => {
    const link = jest.spyOn(fs, 'linkSync').mockImplementationOnce((source, dest) => {
        fs.copyFileSync(source, dest);
        throw Object.assign(new Error('exists'), { code: 'EEXIST' });
    });
    try {
        expect(loadDevKey(keyPath).asymmetricKeyType).toBe('ec');
    } finally {
        link.mockRestore();
    }
});

test('reports a key creation error and cleans up the temporary key', () => {
    const link = jest.spyOn(fs, 'linkSync').mockImplementationOnce(() => {
        throw new Error('link failed');
    });
    try {
        expect(() => loadDevKey(keyPath)).toThrow('Cannot use development signing key');
        expect(fs.readdirSync(fixture)).toEqual([]);
    } finally {
        link.mockRestore();
    }
});

test('rejects a key that is not P-256', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'secp384r1' });
    fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    expect(() => loadDevKey(keyPath)).toThrow('Cannot use development signing key');
});

test('rejects a changed file after opening', () => {
    loadDevKey(keyPath);
    const actualFstat = fs.fstatSync;
    const spy = jest.spyOn(fs, 'fstatSync').mockImplementationOnce((fd) => {
        const stat = actualFstat(fd);
        stat.ino += 1;
        return stat;
    });
    try {
        expect(() => loadDevKey(keyPath)).toThrow('Cannot use development signing key');
    } finally {
        spy.mockRestore();
    }
});

test('does not apply POSIX permission bits on Windows', () => {
    loadDevKey(keyPath);
    fs.chmodSync(keyPath, 0o644);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    if (!platform) throw new Error('Missing platform descriptor');
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
        expect(loadDevKey(keyPath).asymmetricKeyType).toBe('ec');
    } finally {
        Object.defineProperty(process, 'platform', platform);
    }
});
