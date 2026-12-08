jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));
jest.mock('node:fs', () => ({ realpathSync: (path: string) => path }));

import { execFileSync } from 'node:child_process';
import { localBuildSuffix } from '../../../src/ts/platforms/node/buildSuffix';

const git = jest.mocked(execFileSync);

beforeEach(() => git.mockReset());

test.each([
    ['same', 'same', '', '-local'],
    ['same', 'other', '', '-dirty'],
    ['same', 'same', '?? new-file', '-dirty'],
    ['same', 'same', ' M modified', '-dirty'],
    ['same', 'same', 'M  staged', '-dirty'],
] as const)('compares Git state', (head, upstream, status, expected) => {
    git.mockReturnValueOnce('/repo')
        .mockReturnValueOnce(head)
        .mockReturnValueOnce(upstream)
        .mockReturnValueOnce(status);
    expect(localBuildSuffix('/repo')).toBe(expected);
    expect(git).toHaveBeenNthCalledWith(
        2,
        'git',
        ['--no-optional-locks', 'rev-parse', 'HEAD'],
        expect.objectContaining({ cwd: '/repo' }),
    );
    expect(git).toHaveBeenNthCalledWith(
        3,
        'git',
        ['--no-optional-locks', 'rev-parse', '@{upstream}'],
        expect.any(Object),
    );
    expect(git).toHaveBeenNthCalledWith(
        4,
        'git',
        ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=normal'],
        expect.any(Object),
    );
});

test('marks Git failure dirty, including a missing upstream', () => {
    git.mockReturnValueOnce('/repo')
        .mockReturnValueOnce('head')
        .mockImplementationOnce(() => {
            throw new Error('missing upstream');
        });
    expect(localBuildSuffix('/repo')).toBe('-dirty');
});

test('ignores repository overrides and rejects a parent worktree', () => {
    const overrides = {
        GIT_DIR: '/other/.git',
        GIT_WORK_TREE: '/other',
        GIT_CONFIG_GLOBAL: '/other/config',
        GIT_CONFIG_SYSTEM: '/other/system-config',
        GIT_CONFIG_NOSYSTEM: '1',
        Git_Config_Global: '/other/mixed-case-config',
        Git_Dir: '/other/mixed-case.git',
        GIT_CONFIG_COUNT: 'malformed',
    };
    const saved = jest.replaceProperty(process, 'env', { ...overrides, PATH: '/custom/git/bin' });
    try {
        git.mockReturnValueOnce('/parent');
        expect(localBuildSuffix('/parent/export')).toBe('-dirty');
        expect(git).toHaveBeenCalledTimes(1);
        expect(git).toHaveBeenLastCalledWith(
            'git',
            ['--no-optional-locks', 'rev-parse', '--show-toplevel'],
            expect.objectContaining({ env: { PATH: '/custom/git/bin' } }),
        );
    } finally {
        saved.restore();
    }
});
