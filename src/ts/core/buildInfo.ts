import * as runtime from './runtime';

declare const __GS_BUILD_SUFFIX__: string | undefined;

const isLocalBuild = (): boolean =>
    typeof __GS_BUILD_SUFFIX__ !== 'undefined'
        ? __GS_BUILD_SUFFIX__ !== ''
        : !runtime.isTest() && !runtime.isGithubActions();

const buildSuffix = (): string => {
    // esbuild removes this branch and its platform import from the renderer bundles.
    if (typeof __GS_BUILD_SUFFIX__ === 'undefined') {
        if (!isLocalBuild()) return '';
        const { platform } = require('./platform/port') as typeof import('./platform/port');
        return platform().paths.sourceBuildSuffix?.() ?? '-dirty';
    }
    return __GS_BUILD_SUFFIX__;
};

export { isLocalBuild, buildSuffix };
