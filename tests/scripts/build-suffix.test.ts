jest.mock('../../src/ts/platforms/node/buildSuffix', () => ({ localBuildSuffix: jest.fn() }));

import { localBuildSuffix } from '../../src/ts/platforms/node/buildSuffix';
import { resolveBuildSuffix } from '../../scripts/lib/build-suffix';
import { ROOT } from '../../scripts/lib/build-paths';

const git = jest.mocked(localBuildSuffix);
const suffix = process.env.GS_BUILD_SUFFIX;
const actions = process.env.GITHUB_ACTIONS;

afterEach(() => {
    if (suffix === undefined) delete process.env.GS_BUILD_SUFFIX;
    else process.env.GS_BUILD_SUFFIX = suffix;
    if (actions === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = actions;
    git.mockReset();
});

test.each(['', '-local', '-dirty'] as const)('uses Turbo input %p', (value) => {
    process.env.GS_BUILD_SUFFIX = value;
    process.env.GITHUB_ACTIONS = 'true';
    expect(resolveBuildSuffix()).toBe(value);
    expect(git).not.toHaveBeenCalled();
});

test('uses no suffix on GitHub Actions without valid input', () => {
    delete process.env.GS_BUILD_SUFFIX;
    process.env.GITHUB_ACTIONS = 'true';
    expect(resolveBuildSuffix()).toBe('');
    expect(git).not.toHaveBeenCalled();
});

test.each(['-local', '-dirty'] as const)('resolves %s directly for local builds', (value) => {
    process.env.GS_BUILD_SUFFIX = 'invalid';
    delete process.env.GITHUB_ACTIONS;
    git.mockReturnValue(value);
    expect(resolveBuildSuffix()).toBe(value);
    expect(git).toHaveBeenCalledWith(ROOT);
});
