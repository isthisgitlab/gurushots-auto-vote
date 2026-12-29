/**
 * The move of an unusable settings file out of the way, for the Electron/CLI transport where the configuration is a
 * plain file in the user-data directory (the node family's storage). The helper takes the file path and touches only
 * what it is given. Nothing here imports storage.ts, so a test's `jest.mock('settings/storage')` still rules over
 * every caller.
 */

import * as fs from 'node:fs';

import { errorMessage } from '../../core/errorMessage';

import type { QuarantineResult } from '../../core/settings/storageTypes';

/**
 * Renames the unusable file out of the way, so the next save does not overwrite it; the caller built `backupPath`
 * (`<file>.corrupt-<time>`, the time part of the name). Answers where it went, or why it did not.
 */
export const renameToCorruptBackup = (file: string, backupPath: string): QuarantineResult => {
    try {
        fs.renameSync(file, backupPath);
        return { ok: true, path: backupPath };
    } catch (err) {
        return { ok: false, error: errorMessage(err) ?? 'unknown error' };
    }
};
