import { execFileSync } from 'node:child_process';

const localBuildSuffix = (root: string): '-local' | '-dirty' => {
    try {
        const git = (args: string[]) =>
            execFileSync('git', ['--no-optional-locks', ...args], {
                cwd: root,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim();
        const head = git(['rev-parse', 'HEAD']);
        const upstream = git(['rev-parse', '@{upstream}']);
        const status = git(['status', '--porcelain=v1', '--untracked-files=normal']);
        return head === upstream && status === '' ? '-local' : '-dirty';
    } catch {
        return '-dirty';
    }
};

export { localBuildSuffix };
