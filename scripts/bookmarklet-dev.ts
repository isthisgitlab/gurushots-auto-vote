import { randomBytes, createHash, createPublicKey } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { commonOptions, entryPoints, perEntryOptions } from './build-react/entries';
import { escapeBookmarkletHref, rawBookmarkletHref } from './build-site/bookmarklet';
import { loadDevKey } from './bookmarklet-dev-key';
import { createBookmarkletBootstrap, signBookmarkletManifest } from './bookmarklet-update';
import { runIfMain } from './lib/run-if-main';
import { modelAssetsDir, prepareBookmarkletModel } from './lib/bookmarklet-model';

const SITE = 'https://gurushots.com';
type Asset = { body: Buffer; type: string; headers?: Record<string, string> };

const startBookmarkletDev = async (keyPath?: string) => {
    const assets = new Map<string, Asset>();
    const modelFiles = new Map<string, { file: string; size: number }>();
    let origin = '';
    const server = http.createServer((request, response) => {
        response.setHeader('Cache-Control', 'no-store');
        if (!origin || request.headers.host !== new URL(origin).host) {
            response.writeHead(400).end();
            return;
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
            response.writeHead(405, { Allow: 'GET, HEAD' }).end();
            return;
        }
        const asset = assets.get(String(request.url));
        if (!asset) {
            const modelFile = modelFiles.get(String(request.url));
            if (modelFile) {
                response.writeHead(200, {
                    'Content-Type': 'application/octet-stream',
                    'Content-Length': modelFile.size,
                    'Access-Control-Allow-Origin': SITE,
                });
                if (request.method === 'HEAD') response.end();
                else
                    fs.createReadStream(modelFile.file)
                        .on('error', () => response.destroy())
                        .pipe(response);
                return;
            }
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { 'Content-Type': asset.type, ...asset.headers });
        response.end(request.method === 'HEAD' ? undefined : asset.body);
    });
    await new Promise<void>((resolve, reject) => {
        const onError = (error: NodeJS.ErrnoException) => {
            reject(error.code === 'EADDRINUSE' ? new Error('Address 127.0.0.1:17837 is already in use.') : error);
        };
        server.once('error', onError);
        server.listen({ host: '127.0.0.1', port: 17837, exclusive: true }, () => {
            server.off('error', onError);
            resolve();
        });
    });
    try {
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('No server address');
        origin = `http://127.0.0.1:${address.port}`;
        const privateKey = loadDevKey(keyPath);
        const publicKey = createPublicKey(privateKey);
        const bootstrap = createBookmarkletBootstrap({ channel: 'dev', origin: `${origin}/`, publicKey });
        const capability = randomBytes(32).toString('hex');
        const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bookmarklet-dev-'));
        let css: Buffer;
        try {
            const cssPath = path.join(temp, 'styles.css');
            execFileSync(
                path.resolve('node_modules/.bin/tailwindcss'),
                ['-i', 'src/styles/styles.css', '-o', cssPath, '--minify'],
                { stdio: 'pipe' },
            );
            css = fs.readFileSync(cssPath);
        } finally {
            fs.rmSync(temp, { recursive: true, force: true });
        }
        const model = await prepareBookmarkletModel();
        const digest = model.directory.split('/')[1];
        for (const [name, asset] of Object.entries(model.manifest)) {
            modelFiles.set(`/${model.directory}${name}`, {
                file: path.join(modelAssetsDir, digest, name),
                size: asset.size,
            });
        }
        const define = {
            ...commonOptions.define,
            'process.env.NODE_ENV': JSON.stringify('production'),
            __BOOKMARKLET_DEV_ORIGIN__: JSON.stringify(origin),
            __BOOKMARKLET_DEV_CAPABILITY__: JSON.stringify(capability),
            __BOOKMARKLET_STYLES__: JSON.stringify(css.toString('utf8')),
            __BOOKMARKLET_MODEL_MANIFEST__: JSON.stringify(model.manifest),
            __BOOKMARKLET_MODEL_DIRECTORY__: JSON.stringify(model.directory),
        };
        const bundle = async (name: 'bookmarkletLoader' | 'bookmarkletPanel') => {
            const result = await build({
                ...commonOptions,
                ...perEntryOptions[name],
                define,
                entryPoints: [entryPoints[name]],
                write: false,
                sourcemap: false,
            });
            return Buffer.from(result.outputFiles[0].contents);
        };
        const [loader, panel] = await Promise.all([bundle('bookmarkletLoader'), bundle('bookmarkletPanel')]);
        const integrity = `sha384-${createHash('sha384').update(loader).digest('base64')}`;
        const manifest = signBookmarkletManifest(privateKey, { channel: 'dev', loader: 'loader.js', integrity });
        const bootstrapIntegrity = `sha384-${createHash('sha384').update(bootstrap).digest('base64')}`;
        const href = escapeBookmarkletHref(rawBookmarkletHref(`${origin}/bootstrap.js`, bootstrapIntegrity, true));
        const installer = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Install development bookmark</title></head><body><h1>Install development bookmark</h1><p>Drag this link to your bookmarks bar.</p><a href="${href}">GuruShots Auto Vote (Dev)</a></body></html>`;
        const html =
            '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="styles.css"><script defer src="bookmarkletPanel-bundle.js"></script><title>GuruShots Auto Vote</title></head><body><div id="root"></div></body></html>';
        assets.set('/bootstrap.js', {
            body: bootstrap,
            type: 'text/javascript; charset=utf-8',
            headers: { 'Access-Control-Allow-Origin': SITE },
        });
        assets.set('/manifest.json', {
            body: Buffer.from(manifest),
            type: 'application/json; charset=utf-8',
            headers: { 'Access-Control-Allow-Origin': SITE },
        });
        assets.set('/loader.js', {
            body: loader,
            type: 'text/javascript; charset=utf-8',
            headers: { 'Access-Control-Allow-Origin': SITE },
        });
        assets.set('/remote/', {
            body: Buffer.from(html),
            type: 'text/html; charset=utf-8',
            headers: {
                'Content-Security-Policy': `default-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors ${SITE}`,
            },
        });
        assets.set('/remote/bookmarkletPanel-bundle.js', { body: panel, type: 'text/javascript; charset=utf-8' });
        assets.set('/remote/styles.css', { body: css, type: 'text/css; charset=utf-8' });
        const check = await fetch(`${origin}/loader.js`);
        if (!check.ok || !Buffer.from(await check.arrayBuffer()).equals(loader))
            throw new Error('Loader verification failed');
        assets.set('/', { body: Buffer.from(installer), type: 'text/html; charset=utf-8' });
        return { server, origin };
    } catch (error) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        throw error;
    }
};

const main = async () => {
    const { origin, server } = await startBookmarkletDev();
    const url = `${origin}/`;
    const opened =
        os.platform() === 'darwin' &&
        spawnSync('/usr/bin/open', ['-b', 'com.google.Chrome', url], { stdio: 'ignore' }).status === 0;
    console.log(opened ? 'Opened the installer in Google Chrome.' : `Paste ${url} into Google Chrome.`);
    return server;
};
const runCli = () =>
    main().catch((error: Error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
runIfMain(require.main, module, runCli);
export { startBookmarkletDev, main, runCli };
