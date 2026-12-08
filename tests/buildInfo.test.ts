import { isLocalBuild, buildSuffix } from '../src/ts/core/buildInfo';
import { displayVersion } from '../src/ts/core/appVersion';
import { platform } from '../src/ts/core/platform/port';
import { version } from '../package.json';

const savedNodeEnv = process.env.NODE_ENV;
const savedActions = process.env.GITHUB_ACTIONS;

afterEach(() => {
    Reflect.deleteProperty(globalThis, '__GS_BUILD_SUFFIX__');
    process.env.NODE_ENV = savedNodeEnv;
    if (savedActions === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = savedActions;
    jest.restoreAllMocks();
});

test.each(['', '-local', '-dirty'])('uses baked suffix %p for display and logging', (suffix) => {
    Object.assign(globalThis, { __GS_BUILD_SUFFIX__: suffix });
    expect(isLocalBuild()).toBe(suffix !== '');
    expect(buildSuffix()).toBe(suffix);
    expect(displayVersion()).toBe(`${version}${suffix}`);
    expect(displayVersion('2.3.4')).toBe(`2.3.4${suffix}`);
});

test.each(['test', 'actions'])('source %s runs have no suffix', (mode) => {
    process.env.NODE_ENV = mode === 'test' ? 'test' : 'production';
    if (mode === 'actions') process.env.GITHUB_ACTIONS = 'true';
    else delete process.env.GITHUB_ACTIONS;
    expect(isLocalBuild()).toBe(false);
    expect(buildSuffix()).toBe('');
});

test('source local decisions do not resolve Git for logging', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.GITHUB_ACTIONS;
    const paths = platform().paths;
    const saved = paths.sourceBuildSuffix;
    const resolve = jest.fn<'-local' | '-dirty', []>().mockReturnValue('-local');
    paths.sourceBuildSuffix = resolve;
    try {
        expect(isLocalBuild()).toBe(true);
        expect(resolve).not.toHaveBeenCalled();
        expect(buildSuffix()).toBe('-local');
        paths.sourceBuildSuffix = null;
        expect(buildSuffix()).toBe('-dirty');
    } finally {
        paths.sourceBuildSuffix = saved;
    }
});
