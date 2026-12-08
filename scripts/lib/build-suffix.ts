import { localBuildSuffix } from '../../src/ts/platforms/node/buildSuffix';
import { ROOT } from './build-paths';

const resolveBuildSuffix = (): '' | '-local' | '-dirty' => {
    const suffix = process.env.GS_BUILD_SUFFIX;
    if (suffix === '' || suffix === '-local' || suffix === '-dirty') return suffix;
    if (process.env.GITHUB_ACTIONS) return '';
    return localBuildSuffix(ROOT);
};

export { resolveBuildSuffix };
