/**
 * The CLI's notice that the saved settings are not in use: plain English, naming the file, saying
 * what happens next, on stderr, and nothing when the settings are in use.
 */

jest.mock('../../src/ts/core/settings', () => ({
    getSettingsRecovery: jest.fn(),
}));
jest.mock('../../src/ts/core/logger', () => ({ printStderr: jest.fn() }));

import loggerModule = require('../../src/ts/core/logger');
import settingsModule = require('../../src/ts/core/settings');
import type * as noticeModule from '../../src/ts/shells/cli/commands/settingsRecovery';

const logger = jest.mocked(loggerModule);
const settings = jest.mocked(settingsModule);
const { describeSettingsRecovery, reportSettingsRecovery } =
    require('../../src/ts/shells/cli/commands/settingsRecovery') as typeof noticeModule;

beforeEach(() => jest.clearAllMocks());

describe('describeSettingsRecovery', () => {
    test('a damaged file says where it went, that defaults apply, and what the copy still holds', () => {
        const text = describeSettingsRecovery({
            code: 'settings-corrupt',
            path: '/u/config.json.corrupt-2026',
            blocking: false,
        });
        expect(text).toContain('config.json was damaged');
        expect(text).toContain('/u/config.json.corrupt-2026');
        expect(text).toContain('the default settings are in use');
        expect(text).toContain('still holds the old settings, including the sign-in');
        expect(text).toContain('delete it once you no longer need it');
    });

    test('an unreadable file says that nothing will be saved until it is fixed, and what to check', () => {
        const text = describeSettingsRecovery({ code: 'settings-unreadable', path: '/u/config.json', blocking: true });
        expect(text).toContain('/u/config.json');
        expect(text).toContain('nothing will be saved');
        expect(text).toContain('can be read and written');
        expect(text).toContain('every read tries again');
    });

    test('an import that may pass by itself says nothing was overwritten, and what to do next', () => {
        const text = describeSettingsRecovery({
            code: 'settings-import-failed',
            path: '/u/settings.json',
            blocking: true,
        });
        expect(text).toContain('The settings.json at /u/settings.json could not be imported just now');
        expect(text).toContain('Nothing was overwritten');
        expect(text).toContain('Close other programs that use the file');
        expect(text).toContain('the next start tries the import again');
    });

    test('an import that may pass names the reason when there is one, and none when there is not', () => {
        const said = describeSettingsRecovery({
            code: 'settings-import-failed',
            path: '/u/settings.json',
            blocking: true,
            detail: 'busy',
        });
        expect(said).toContain('could not be imported just now (busy), so nothing will be saved');

        const unsaid = describeSettingsRecovery({
            code: 'settings-import-failed',
            path: '/u/settings.json',
            blocking: true,
            detail: undefined,
        });
        expect(unsaid).toContain('could not be imported just now, so nothing will be saved');
        expect(unsaid).toContain('the next start tries the import again');
    });

    test('an import that cannot pass says the defaults were stored, the file was left as it is, and how to import it once fixed', () => {
        const corrupt = describeSettingsRecovery({
            code: 'settings-import-failed',
            path: '/u/settings.json',
            blocking: false,
            detail: 'corrupt',
        });
        expect(corrupt).toContain('it is not a readable settings file');
        expect(corrupt).toContain('the default settings were saved in its place');
        expect(corrupt).toContain('the file was left as it is');
        expect(corrupt).toContain('delete config.json and v2-import.json');
        expect(corrupt).toContain('(keep settings.json there)');
        expect(corrupt).not.toContain('delete all local data');

        const migration = describeSettingsRecovery({
            code: 'settings-import-failed',
            path: '/u/settings.json',
            blocking: false,
            detail: 'migration-failed',
        });
        expect(migration).toContain('cannot be converted to the current settings format');
    });
});

describe('reportSettingsRecovery', () => {
    test('prints the notice on stderr', () => {
        settings.getSettingsRecovery.mockReturnValue({
            code: 'settings-corrupt',
            path: '/u/config.json.corrupt-1',
            blocking: false,
        });

        reportSettingsRecovery();

        expect(logger.printStderr).toHaveBeenCalledTimes(1);
        expect(logger.printStderr).toHaveBeenCalledWith(expect.stringContaining('/u/config.json.corrupt-1'));
    });

    test('says nothing when the settings are in use', () => {
        settings.getSettingsRecovery.mockReturnValue(null);

        reportSettingsRecovery();

        expect(logger.printStderr).not.toHaveBeenCalled();
    });
});
