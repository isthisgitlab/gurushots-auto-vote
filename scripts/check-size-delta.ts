#!/usr/bin/env node
/**
 * Renderer bundle size gate — DELTA based, not an absolute ceiling.
 *
 * size-limit fails whenever total size crosses a fixed number, so any organic
 * growth forces a limit bump to an arbitrary round value. What we actually want
 * to catch is a *jump*: a single change that adds a lot (e.g. accidentally
 * pulling zod / a heavy dep into a bundle, ~60 kB), while letting a few kB of
 * real feature growth through without ceremony.
 *
 * This compares each bundle's current brotli size against a committed baseline
 * (`.size-baseline.json`) and FAILS only when a bundle grew by more than the
 * threshold (default 5 kB) since that baseline. When growth is intentional you
 * refresh the baseline with `--update` (or `pnpm size:update`) and commit the
 * new numbers — the diff shows exactly how much each bundle moved.
 *
 * Brotli sizing is done here with zlib at quality 11 so the baseline and the
 * check are always measured the same way (self-consistent, even if the absolute
 * number differs slightly from size-limit's).
 *
 * Usage:
 *   node --import tsx scripts/check-size-delta.ts            # check (exit 1 on a too-big jump)
 *   node --import tsx scripts/check-size-delta.ts --update   # rewrite the baseline to current
 *   SIZE_DELTA_KB=8 node --import tsx scripts/check-size-delta.ts   # override the threshold
 *
 * Assumes the bundles are already built (the `size` npm script runs build:react
 * first).
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import { isPlainObject } from '../src/ts/core/plainObject';
import { runIfMain } from './lib/run-if-main';
import { rendererBundleDir } from './lib/build-paths';

const ROOT = path.join(__dirname, '..');
const BASELINE_PATH = path.join(ROOT, '.size-baseline.json');

// The deterministic full renderer bundles produced by scripts/build-react.ts.
const rendererDir = rendererBundleDir(false);
const BUNDLES = [
    {
        name: 'app',
        path: path.relative(ROOT, path.join(rendererDir, 'app-bundle.js')),
        label: 'app (Electron renderer)',
    },
    {
        name: 'login',
        path: path.relative(ROOT, path.join(rendererDir, 'login-bundle.js')),
        label: 'login (Electron renderer)',
    },
    {
        name: 'logs',
        path: path.relative(ROOT, path.join(rendererDir, 'logs-bundle.js')),
        label: 'logs (Electron renderer)',
    },
    {
        name: 'capacitor',
        path: path.relative(ROOT, path.join(rendererDir, 'capacitor-bundle.js')),
        label: 'capacitor (Android WebView)',
    },
    {
        name: 'web',
        path: path.relative(ROOT, path.join(rendererDir, 'web-bundle.js')),
        label: 'web (browser tab, pnpm web)',
    },
    {
        name: 'remote',
        path: path.relative(ROOT, path.join(rendererDir, 'remote-bundle.js')),
        label: 'remote (phone page)',
    },
    {
        name: 'remoteLoader',
        path: path.relative(ROOT, path.join(rendererDir, 'remoteLoader-bundle.js')),
        label: 'remoteLoader (phone /remote/ loader)',
    },
    {
        name: 'headless',
        path: path.relative(ROOT, path.join(rendererDir, 'headless-bundle.js')),
        label: 'headless (Android background service)',
    },
    {
        name: 'preload',
        path: path.relative(ROOT, path.join(rendererDir, 'preload-bundle.js')),
        label: 'preload (Electron sandboxed preload)',
    },
    {
        name: 'preloadLogs',
        path: path.relative(ROOT, path.join(rendererDir, 'preloadLogs-bundle.js')),
        label: 'preloadLogs (Logs window preload)',
    },
];

const BOOKMARKLET_BUNDLES = [
    {
        name: 'bookmarkletLoader',
        path: path.relative(ROOT, path.join(rendererDir, 'bookmarkletLoader-bundle.js')),
        label: 'bookmarkletLoader (GuruShots loader)',
    },
    {
        name: 'bookmarkletPanel',
        path: path.relative(ROOT, path.join(rendererDir, 'bookmarkletPanel-bundle.js')),
        label: 'bookmarkletPanel (embedded panel)',
    },
    {
        name: 'bookmarkletControl',
        path: path.relative(ROOT, path.join(rendererDir, 'bookmarkletControl-bundle.js')),
        label: 'bookmarkletControl (control window)',
    },
];

const THRESHOLD_KB = Number.parseFloat(process.env.SIZE_DELTA_KB || '5');
const THRESHOLD_BYTES = Math.round(THRESHOLD_KB * 1024);

const UPDATE = process.argv.includes('--update');

const kb = (bytes: number) => `${(bytes / 1024).toFixed(2)} kB`;
const signedKb = (bytes: number) => `${bytes >= 0 ? '+' : ''}${(bytes / 1024).toFixed(2)} kB`;

const brotliSize = (filePath: string) => {
    const buf = fs.readFileSync(filePath);
    const compressed = zlib.brotliCompressSync(buf, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
    });
    return compressed.length;
};

// Parsed JSON, so each entry is checked with typeof before it is used.
const readBaseline = (): Record<string, unknown> => {
    try {
        const raw = fs.readFileSync(BASELINE_PATH, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        return isPlainObject(parsed) ? parsed : {};
    } catch {
        return {};
    }
};

const main = () => {
    const baseline = readBaseline();
    const measured: Record<string, number> = {};
    const rows = [];
    let failed = false;
    let missingBaseline = false;

    for (const bundle of [...BUNDLES, ...BOOKMARKLET_BUNDLES]) {
        const abs = path.join(ROOT, bundle.path);
        if (!fs.existsSync(abs)) {
            console.error(
                `✗ ${bundle.label}: bundle not found at ${bundle.path} — build first (pnpm run build:react).`,
            );
            failed = true;
            continue;
        }
        const current = brotliSize(abs);
        measured[bundle.name] = current;

        const base = baseline[bundle.name];
        if (typeof base !== 'number') {
            rows.push({ bundle, current, base: null, delta: null });
            missingBaseline = true;
            continue;
        }
        const delta = current - base;
        rows.push({ bundle, current, base, delta });
        if (!UPDATE && delta > THRESHOLD_BYTES) {
            failed = true;
        }
    }

    // Report table.
    console.log(`\nBundle size delta (threshold: +${THRESHOLD_KB} kB per bundle vs baseline)\n`);
    for (const row of rows) {
        const { bundle, current, base, delta } = row;
        if (base === null) {
            console.log(`  • ${bundle.label.padEnd(38)} ${kb(current).padStart(10)}   (no baseline)`);
            continue;
        }
        const flag = delta > THRESHOLD_BYTES ? '  ✗ JUMP' : delta < 0 ? '  ↓' : '';
        console.log(
            `  • ${bundle.label.padEnd(38)} ${kb(current).padStart(10)}   ${signedKb(delta).padStart(10)}${flag}`,
        );
    }
    console.log('');

    if (UPDATE) {
        const next = { ...baseline, ...measured };
        fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 4)}\n`, 'utf8');
        console.log(`✔ Baseline updated (${BASELINE_PATH}). Commit it so the new sizes are the reference.`);
        process.exit(failed ? 1 : 0); // failed here only means a bundle was missing
    }

    if (missingBaseline) {
        console.error(
            '✗ One or more bundles have no baseline entry. Run `pnpm size:update` and commit .size-baseline.json.',
        );
        process.exit(1);
    }

    if (failed) {
        console.error(
            `✗ A bundle grew by more than +${THRESHOLD_KB} kB. If that's an accidental heavy import, fix it; if the\n` +
                '  growth is intentional, run `pnpm size:update` and commit the new .size-baseline.json.',
        );
        process.exit(1);
    }

    console.log('✔ All bundles within +' + THRESHOLD_KB + ' kB of baseline.');
    process.exit(0);
};

runIfMain(require.main, module, main);

export { main };
