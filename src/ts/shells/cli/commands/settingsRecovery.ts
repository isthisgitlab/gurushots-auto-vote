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
const describeSettingsRecovery = ({ code, path }: Pick<SettingsRecovery, 'code' | 'path'>): string => {
    switch (code) {
        case 'settings-corrupt':
            return `The saved settings could not be read (config.json was damaged). It was moved to ${path} and the default settings are in use. You can save new settings as usual. The damaged copy still holds the old settings, including the sign-in; keep it if you want to read the old values from it by hand, and delete it once you no longer need it.`;
        case 'settings-unreadable':
            return `The saved settings at ${path} cannot be read, or cannot be moved aside, so nothing will be saved until that is fixed. The default settings are in use. Check that the file belongs to this account and can be read and written; every read tries again, so nothing to do is left once it can.`;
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
