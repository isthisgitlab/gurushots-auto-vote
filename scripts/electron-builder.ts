/** Desktop installer names and the macOS display version carry the local build suffix. */

import packageJson from '../package.json';
import { resolveBuildSuffix } from './lib/build-suffix';
const { build, version } = packageJson;

const suffix = resolveBuildSuffix();
const suffixedArtifact = (artifactName: string) => artifactName.replace(`\${version}`, `\${version}${suffix}`);

// Package metadata stays aligned with package.json; this maps the isolated full assembly to the established dist path.
export default {
    ...build,
    files: [
        ...build.files.filter((pattern) => pattern !== 'dist/**/*'),
        {
            from: 'out/assembly/full',
            to: 'dist',
            filter: ['**/*', '!vision-model${/*}', '!ort-wasm-simd-threaded.*'],
        },
    ],
    mac: {
        ...build.mac,
        artifactName: suffixedArtifact(build.mac.artifactName),
        ...(suffix && { bundleShortVersion: `${version}${suffix}` }),
    },
    win: { ...build.win, artifactName: suffixedArtifact(build.win.artifactName) },
    linux: { ...build.linux, artifactName: suffixedArtifact(build.linux.artifactName) },
};
