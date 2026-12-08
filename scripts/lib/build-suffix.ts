import { localBuildSuffix } from '../../src/ts/platforms/node/buildSuffix';
import { ROOT } from './build-paths';

type BuildSuffix = '' | '-local' | '-dirty';

const resolveBuildSuffix = ({ readTurboSuffix = true } = {}): BuildSuffix => {
    if (process.env.GITHUB_ACTIONS) return '';
    const suffix = readTurboSuffix ? process.env.GS_BUILD_SUFFIX : undefined;
    if (suffix === '' || suffix === '-local' || suffix === '-dirty') return suffix;
    return localBuildSuffix(ROOT);
};

export { resolveBuildSuffix };
export type { BuildSuffix };
