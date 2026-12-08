import { version } from '../../../package.json';
import { buildSuffix } from './buildInfo';

const displayVersion = (v: string = version): string => `${v}${buildSuffix()}`;

export { displayVersion };
