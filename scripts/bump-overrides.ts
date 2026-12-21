/**
 * Bumps the exact version pins in pnpm-workspace.yaml (`catalog:` and
 * `overrides:`), which `ncu -u` leaves alone. Part of `pnpm bump`.
 */
import fs from 'node:fs';
import path from 'node:path';
import ncu from 'npm-check-updates';
import { parseDocument, type Scalar } from 'yaml';
import { runIfMain } from './lib/run-if-main';

const WORKSPACE = path.join(__dirname, '..', 'pnpm-workspace.yaml');

/** Ranges, `catalog:`, `npm:` aliases and `-` are not pins, so they stay as written. */
const EXACT_VERSION = /^\d+\.\d+\.\d+(-[\w.-]+)?$/;

/** `parent@1>name@<2` → `name`. A `>` after a space or `@` belongs to a version range. */
const packageName = (key: string): string => {
    const target = key.split(/(?<=[^ |@])>/).pop() as string;
    const at = target.indexOf('@', 1);
    return at === -1 ? target : target.slice(0, at);
};

/** The newer version of `name`, or undefined. One lookup per pin: two keys may pin the same package. */
const newerVersion = async (name: string, pinned: string, cooldown: string): Promise<string | undefined> => {
    const upgraded = (await ncu.run({
        packageData: JSON.stringify({ dependencies: { [name]: pinned } }),
        jsonUpgraded: true,
        cooldown,
    })) as Record<string, string>;
    return upgraded[name];
};

const main = async (): Promise<void> => {
    let source = fs.readFileSync(WORKSPACE, 'utf8');
    const document = parseDocument(source);
    const cooldown = `${Number(document.get('minimumReleaseAge') ?? 0)}m`;
    const edits: { start: number; end: number; version: string }[] = [];

    for (const section of ['catalog', 'overrides']) {
        const workspace = document.toJS() as Record<string, Record<string, string> | undefined>;
        const entries = workspace[section] ?? {};
        for (const [key, pinned] of Object.entries(entries)) {
            if (!EXACT_VERSION.test(pinned)) continue;
            const version = await newerVersion(packageName(key), pinned, cooldown);
            if (!version) continue;
            // Every key here came out of the document, so its node and source range exist.
            const node = document.getIn([section, key], true) as Scalar;
            const [start, end] = node.range as [number, number, number];
            edits.push({ start, end, version: source.slice(start, end).replace(pinned, version) });
            console.log(`${section}: ${key} ${pinned} → ${version}`);
        }
    }

    // Last first, so earlier offsets stay valid. Splicing keeps comments and layout.
    for (const { start, end, version } of edits.reverse()) {
        source = source.slice(0, start) + version + source.slice(end);
    }
    if (edits.length) fs.writeFileSync(WORKSPACE, source);
    else console.log('All workspace pins match the latest versions.');
};

runIfMain(require.main, module, main);

export { main };
