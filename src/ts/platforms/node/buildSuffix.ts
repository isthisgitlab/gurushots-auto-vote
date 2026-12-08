import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

// Git's repository-local variables plus its config-file overrides.
const GIT_CHECKOUT_OVERRIDES = new Set([
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_COMMON_DIR',
    'GIT_CONFIG',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CONFIG_SYSTEM',
    'GIT_DIR',
    'GIT_GRAFT_FILE',
    'GIT_IMPLICIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_NO_REPLACE_OBJECTS',
    'GIT_OBJECT_DIRECTORY',
    'GIT_PREFIX',
    'GIT_REPLACE_REF_BASE',
    'GIT_SHALLOW_FILE',
    'GIT_WORK_TREE',
]);

const localBuildSuffix = (root: string): '-local' | '-dirty' => {
    try {
        const env = { ...process.env };
        // Windows environment lookups are case-insensitive.
        for (const key of Object.keys(env)) {
            if (GIT_CHECKOUT_OVERRIDES.has(key.toUpperCase())) delete env[key];
        }
        const git = (args: string[]) =>
            execFileSync('git', ['--no-optional-locks', ...args], {
                cwd: root,
                env,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
        if (realpathSync(git(['rev-parse', '--show-toplevel'])) !== realpathSync(root)) return '-dirty';
        const head = git(['rev-parse', 'HEAD']);
        const upstream = git(['rev-parse', '@{upstream}']);
        const status = git(['status', '--porcelain=v1', '--untracked-files=normal']);
        return head === upstream && status === '' ? '-local' : '-dirty';
    } catch {
        return '-dirty';
    }
};

export { localBuildSuffix };
