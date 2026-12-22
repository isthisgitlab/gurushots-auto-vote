jest.unmock('fs');
jest.unmock('node:fs');
jest.unmock('path');
jest.unmock('node:path');

jest.mock('node:child_process', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('node:child_process')>('node:child_process'),
    spawnSync: jest.fn(),
}));

jest.mock('esbuild', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('esbuild')>('esbuild'),
    build: jest.fn(jest.requireActual<typeof import('esbuild')>('esbuild').build),
}));

import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import { main, runCli, startBookmarkletDev } from '../../scripts/bookmarklet-dev';

jest.setTimeout(120000);

test('serves only the development assets on the bound host', async () => {
    const { server, origin } = await startBookmarkletDev();
    try {
        const installer = await fetch(origin);
        const html = await installer.text();
        const loader = await fetch(`${origin}/loader.js`);
        const bytes = Buffer.from(await loader.arrayBuffer());
        expect(html).toContain(`sha384-${createHash('sha384').update(bytes).digest('base64')}`);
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
    await expect(startBookmarkletDev()).rejects.toThrow('build failed');
});

test('rejects startup when loader verification fails', async () => {
    const original = global.fetch;
    global.fetch = jest
        .fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>()
        .mockResolvedValue(new Response('wrong'));
    try {
        await expect(startBookmarkletDev()).rejects.toThrow('Loader verification failed');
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
    }
});

test('reports a startup error', async () => {
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const previous = process.exitCode;
    jest.mocked(build).mockRejectedValueOnce(new Error('build failed'));
    try {
        await runCli();
        expect(error).toHaveBeenCalledWith('build failed');
        expect(process.exitCode).toBe(1);
    } finally {
        process.exitCode = previous;
        error.mockRestore();
    }
});

test.each([null, 'unexpected'])('rejects an invalid server address', async (address) => {
    const spy = jest.spyOn(http.Server.prototype, 'address').mockReturnValueOnce(address);
    try {
        await expect(startBookmarkletDev()).rejects.toThrow('No server address');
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
        await expect(startBookmarkletDev()).rejects.toThrow('Loader verification failed');
    } finally {
        global.fetch = original;
    }
});
