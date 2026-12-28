/**
 * Tells a CLI user, on stderr, that the saved settings are not in use and why (see settings/persistence.ts
 * getSettingsRecovery), so a command's output is not mistaken for the result of the settings they had.
 */

import * as logger from '../../../core/logger';
import * as settings from '../../../core/settings';

import type { SettingsRecovery } from '../../../core/settings';

/**
 * The notice for one recovery state: what happened, why, and what comes next.
 */
const describeSettingsRecovery = ({
    code,
    path,
    blocking,
    detail,
}: Pick<SettingsRecovery, 'code' | 'path' | 'blocking' | 'detail'>): string => {
    switch (code) {
        case 'settings-corrupt':
            return `The saved settings could not be read (config.json was damaged). It was moved to ${path} and the default settings are in use. You can save new settings as usual. The damaged copy still holds the old settings, including the sign-in; keep it if you want to read the old values from it by hand, and delete it once you no longer need it.`;
        case 'settings-unreadable':
            return `The saved settings at ${path} cannot be read, or cannot be moved aside, so nothing will be saved until that is fixed. The default settings are in use. Check that the file belongs to this account and can be read and written; every read tries again, so nothing to do is left once it can.`;
        case 'settings-import-failed':
            return blocking
                ? `The settings.json at ${path} could not be imported just now${detail === undefined ? '' : ` (${detail})`}, so nothing will be saved and the default settings are in use. Nothing was overwritten. Close other programs that use the file and check that this account can read it and write to its folder; the next start tries the import again.`
                : `The settings.json at ${path} could not be imported (${detail === 'migration-failed' ? 'its settings cannot be converted to the current settings format' : 'it is not a readable settings file'}), so the default settings were saved in its place and the file was left as it is. To import it once it is fixed: quit the app, then in the folder that holds settings.json delete config.json and v2-import.json, and move any config.json.corrupt-* copy out of that folder too (keep settings.json there); start the app again, and the next start imports the fixed file once. Importing replaces the settings in use until then — any changed since the defaults were written, and the current sign-in — with the imported ones.`;
    }
};

/**
 * Prints the notice when the stored settings are not in use; nothing otherwise.
 */
const reportSettingsRecovery = (): void => {
    const recovery = settings.getSettingsRecovery();
    if (recovery) logger.printStderr(describeSettingsRecovery(recovery));
};

export { describeSettingsRecovery, reportSettingsRecovery };
