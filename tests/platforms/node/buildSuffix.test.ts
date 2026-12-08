jest.mock('node:child_process', () => ({ execFileSync: jest.fn() }));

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
    git.mockReturnValueOnce(head).mockReturnValueOnce(upstream).mockReturnValueOnce(status);
    expect(localBuildSuffix('/repo')).toBe(expected);
    expect(git).toHaveBeenNthCalledWith(
        1,
        'git',
        ['--no-optional-locks', 'rev-parse', 'HEAD'],
        expect.objectContaining({ cwd: '/repo' }),
    );
    expect(git).toHaveBeenNthCalledWith(
        2,
        'git',
        ['--no-optional-locks', 'rev-parse', '@{upstream}'],
        expect.any(Object),
    );
    expect(git).toHaveBeenNthCalledWith(
        3,
        'git',
        ['--no-optional-locks', 'status', '--porcelain=v1', '--untracked-files=normal'],
        expect.any(Object),
    );
});

test('marks Git failure dirty, including a missing upstream', () => {
    git.mockReturnValueOnce('head').mockImplementationOnce(() => {
        throw new Error('missing upstream');
    });
    expect(localBuildSuffix('/repo')).toBe('-dirty');
});
