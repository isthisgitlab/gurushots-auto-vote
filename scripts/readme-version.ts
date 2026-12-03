#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

import { isPlainObject } from '../src/ts/core/plainObject';
import { runIfMain } from './lib/run-if-main';

const main = () => {
    const check = process.argv.includes('--check');
    const root = path.join(__dirname, '..');
    const pkg: unknown = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const version = isPlainObject(pkg) && typeof pkg.version === 'string' ? pkg.version : undefined;
    if (!version) {
        console.error('No version in package.json');
        process.exit(1);
    }

    // The pattern source matches any prior version via the `v` placeholder regex below — the
    // current `version` value is never spliced into the pattern, so no regex escaping is
    // needed there. It IS spliced verbatim into the *replacement* string, which honours
    // String.replace back-reference sequences ($&, $', $`, $$, $n), so escape `$` → `$$`
    // in case a pre-release tag ever contains one.
    const vRepl = version.replace(/\$/g, '$$$$');

    const v = `[\\d.]+(?:-[a-zA-Z0-9.]+)?`;
    const releases = `https://github.com/isthisgitlab/gurushots-auto-vote/releases`;
    const dl = `${releases}/download/v${v}`;
    const dlRepl = `${releases}/download/v${vRepl}`;

    // Each rule: [pattern, replacement, requirement]. Update mode rewrites every match;
    // --check mode flags both stale matches AND zero matches when the rule is required.
    // Requirement values:
    //   'always' — required in every file (GUI download artifacts; every install doc must list them)
    //   'cli'    — required only in files that already contain a CLI section (a doc with no
    //              gurucli-* references skips them)
    //   false    — optional everywhere
    //
    // Ordering note: `-linux-arm` rules MUST precede `-linux` because /-linux/ matches inside
    // /-linux-arm/. Insert any new variants (e.g. `-linux-riscv`) BEFORE the bare `-linux` rules.
    // The gurucli rules also cover the `-lite` binaries (the suffix follows the matched text); the
    // `.apk` rules look behind for `-lite` because `v` would otherwise read it as a prerelease tag.
    // 'always' / 'cli' / false — see the requirement values above.
    type Requirement = 'always' | 'cli' | false;
    const rules: [pattern: string, replacement: string, required: Requirement][] = [
        // The headline version label is `Latest Version` in README.md and `Jaunākā versija` in
        // README.lv.md; the rewrite keeps whichever label the file carries.
        [`\\*\\*(Latest Version|Jaunākā versija): v${v}`, `**$1: v${vRepl}`, 'always'],
        [`GuruShotsAutoVote-v${v}-x64\\.exe`, `GuruShotsAutoVote-v${vRepl}-x64.exe`, 'always'],
        [`GuruShotsAutoVote-v${v}-arm64\\.dmg`, `GuruShotsAutoVote-v${vRepl}-arm64.dmg`, 'always'],
        [`GuruShotsAutoVote-v${v}-arm64\\.app\\.zip`, `GuruShotsAutoVote-v${vRepl}-arm64.app.zip`, 'always'],
        [`GuruShotsAutoVote-v${v}-x86_64\\.AppImage`, `GuruShotsAutoVote-v${vRepl}-x86_64.AppImage`, 'always'],
        [`GuruShotsAutoVote-v${v}-arm64\\.AppImage`, `GuruShotsAutoVote-v${vRepl}-arm64.AppImage`, 'always'],
        [`GuruShotsAutoVote-v${v}(?<!-lite)\\.apk`, `GuruShotsAutoVote-v${vRepl}.apk`, 'always'],
        [`GuruShotsAutoVote-v${v}-x64-lite\\.exe`, `GuruShotsAutoVote-v${vRepl}-x64-lite.exe`, 'always'],
        [`GuruShotsAutoVote-v${v}-arm64-lite\\.dmg`, `GuruShotsAutoVote-v${vRepl}-arm64-lite.dmg`, 'always'],
        [`GuruShotsAutoVote-v${v}-arm64-lite\\.app\\.zip`, `GuruShotsAutoVote-v${vRepl}-arm64-lite.app.zip`, 'always'],
        [
            `GuruShotsAutoVote-v${v}-x86_64-lite\\.AppImage`,
            `GuruShotsAutoVote-v${vRepl}-x86_64-lite.AppImage`,
            'always',
        ],
        [`GuruShotsAutoVote-v${v}-arm64-lite\\.AppImage`, `GuruShotsAutoVote-v${vRepl}-arm64-lite.AppImage`, 'always'],
        [`GuruShotsAutoVote-v${v}-lite\\.apk`, `GuruShotsAutoVote-v${vRepl}-lite.apk`, 'always'],
        [`gurucli-v${v}-mac`, `gurucli-v${vRepl}-mac`, 'cli'],
        [`gurucli-v${v}-linux-arm`, `gurucli-v${vRepl}-linux-arm`, 'cli'],
        [`gurucli-v${v}-linux`, `gurucli-v${vRepl}-linux`, 'cli'],
        [`${releases}/tag/v${v}\\)`, `${releases}/tag/v${vRepl})`, 'always'],
        [`${dl}/`, `${dlRepl}/`, 'always'],
        [`${dl}/GuruShotsAutoVote-v${v}-x64\\.exe`, `${dlRepl}/GuruShotsAutoVote-v${vRepl}-x64.exe`, 'always'],
        [`${dl}/GuruShotsAutoVote-v${v}-arm64\\.dmg`, `${dlRepl}/GuruShotsAutoVote-v${vRepl}-arm64.dmg`, 'always'],
        [
            `${dl}/GuruShotsAutoVote-v${v}-arm64\\.app\\.zip`,
            `${dlRepl}/GuruShotsAutoVote-v${vRepl}-arm64.app.zip`,
            'always',
        ],
        [
            `${dl}/GuruShotsAutoVote-v${v}-x86_64\\.AppImage`,
            `${dlRepl}/GuruShotsAutoVote-v${vRepl}-x86_64.AppImage`,
            'always',
        ],
        [
            `${dl}/GuruShotsAutoVote-v${v}-arm64\\.AppImage`,
            `${dlRepl}/GuruShotsAutoVote-v${vRepl}-arm64.AppImage`,
            'always',
        ],
        [`${dl}/GuruShotsAutoVote-v${v}(?<!-lite)\\.apk`, `${dlRepl}/GuruShotsAutoVote-v${vRepl}.apk`, 'always'],
        [`${dl}/gurucli-v${v}-mac`, `${dlRepl}/gurucli-v${vRepl}-mac`, 'cli'],
        [`${dl}/gurucli-v${v}-linux-arm`, `${dlRepl}/gurucli-v${vRepl}-linux-arm`, 'cli'],
        [`${dl}/gurucli-v${v}-linux`, `${dlRepl}/gurucli-v${vRepl}-linux`, 'cli'],
        [`chmod \\+x GuruShotsAutoVote-v${v}-\\*\\.AppImage`, `chmod +x GuruShotsAutoVote-v${vRepl}-*.AppImage`, false],
        [`\\./GuruShotsAutoVote-v${v}-\\*\\.AppImage`, `./GuruShotsAutoVote-v${vRepl}-*.AppImage`, false],
        [`\\./gurucli-v${v}-\\[platform\\]`, `./gurucli-v${vRepl}-[platform]`, false],
        // Latvian (README.lv.md) localizes the placeholder as `[platforma]`; without this
        // rule those example lines are invisible to update/verify and silently drift on bumps.
        [`\\./gurucli-v${v}-\\[platforma\\]`, `./gurucli-v${vRepl}-[platforma]`, false],
    ];

    const files = [
        path.join(root, 'README.md'),
        path.join(root, 'README.lv.md'),
        path.join(root, 'docs/usage.md'),
        path.join(root, 'docs/usage.lv.md'),
    ];

    let anyFailure = false;
    let totalChanges = 0;

    for (const file of files) {
        const name = path.relative(root, file);
        const isReadme = path.dirname(file) === root;
        // Read without a prior existsSync so the later write can't act on a file
        // that changed between check and use; a missing README is simply skipped.
        let original;
        try {
            original = fs.readFileSync(file, 'utf8');
        } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
            throw err;
        }
        let content = original;
        let changes = 0;
        let fileFailed = false;
        // A file is treated as having a CLI section if it already references the gurucli binary.
        // 'cli' rules are required only for such files.
        const hasCLI = original.includes('gurucli-v') || original.includes('CLI Applications');

        for (const [pattern, replacement, required] of rules) {
            const isRequired = isReadme && (required === 'always' || (required === 'cli' && hasCLI));
            const re = new RegExp(pattern, 'g');
            const matched = content.match(re);
            if (!matched || matched.length === 0) {
                if (isRequired && check) {
                    console.error(
                        `✗ ${name}: required pattern /${pattern}/ has zero matches — section may have been removed`,
                    );
                    fileFailed = true;
                }
                continue;
            }
            // Compare through replace(): the replacement may carry back-references ($1, $$).
            const correct = matched.every((m) => m.replace(re, replacement) === m);
            if (correct) continue;
            if (check) {
                console.error(`✗ ${name}: ${matched.length} occurrence(s) of /${pattern}/ do not match v${version}`);
                fileFailed = true;
            } else {
                content = content.replace(re, replacement);
                changes += matched.length;
            }
        }

        if (fileFailed) {
            anyFailure = true;
        } else if (!check && content !== original) {
            fs.writeFileSync(file, content, 'utf8');
            console.log(`✓ ${name}: ${changes} occurrence(s) updated to v${version}`);
            totalChanges += changes;
        } else if (!check) {
            console.log(`✓ ${name}: already at v${version}`);
        } else {
            console.log(`✓ ${name}: matches v${version}`);
        }
    }

    if (check && anyFailure) {
        console.error(`\nRun \`pnpm run update:readme\` to fix.`);
        process.exit(1);
    }
    if (!check) {
        console.log(`\n${totalChanges} total replacement(s) for v${version}.`);
    }
};

runIfMain(require.main, module, main);

export { main };
