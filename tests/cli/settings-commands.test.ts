/**
 * Unit tests for the CLI settings commands' per-challenge support. The
 * commands are thin shells over the settings facade, so we mock the facade
 * and assert each command routes to the right per-challenge function with
 * the right arguments. A file-local logger mock supplies sanitizeForLog
 * (used by formatSettingForLog) which the global setup mock omits.
 */

jest.mock('../../src/ts/core/settings');

jest.mock('../../src/ts/core/logger', () => {
    const withCategory = () => ({
        info: jest.fn(),
        error: jest.fn(),
        success: jest.fn(),
        warning: jest.fn(),
        debug: jest.fn(),
    });
    return {
        withCategory: jest.fn(withCategory),
        // formatSettingForLog redacts via this; return a passthrough shape.
        sanitizeForLog: jest.fn((obj: unknown) => obj),
    };
});

import settingsModule = require('../../src/ts/core/settings');
const settings = jest.mocked(settingsModule);
import type * as settingsCommandsModule from '../../src/ts/shells/cli/commands/settings';
import { invalid } from '../helpers/invalid';
const {
    getSetting,
    setSetting,
    resetSetting,
    listProfiles,
    saveProfileFromChallenge,
    applyProfile,
    deleteProfile,
    formatSettingForLog,
} = require('../../src/ts/shells/cli/commands/settings') as typeof settingsCommandsModule;

describe('CLI settings commands — per-challenge support', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        settings.SETTINGS_SCHEMA = invalid({
            exposure: { type: 'number', perChallenge: true, default: 50 },
            theme: { type: 'string', perChallenge: false, default: 'light' },
        });
    });

    test('setSetting with a challengeId routes to setChallengeOverride and parses the value', () => {
        settings.setChallengeOverride.mockReturnValue(true);
        setSetting('exposure', '80', '12345');
        expect(settings.setChallengeOverride).toHaveBeenCalledWith('exposure', '12345', 80);
        expect(settings.setSetting).not.toHaveBeenCalled();
    });

    test('setSetting with a challengeId rejects keys that do not support per-challenge overrides', () => {
        setSetting('theme', 'dark', '12345');
        expect(settings.setChallengeOverride).not.toHaveBeenCalled();
        expect(settings.setSetting).not.toHaveBeenCalled();
    });

    test('setSetting on a schema key without a challengeId sets the global default', () => {
        // Writing an unvalidated top-level key would be read by nothing, so the command
        // would report success and change nothing. The global default is what is meant.
        settings.setGlobalDefault.mockReturnValue(true);
        settings.getGlobalDefault.mockReturnValue(80);

        setSetting('exposure', '80');

        expect(settings.setGlobalDefault).toHaveBeenCalledWith('exposure', 80);
        expect(settings.setSetting).not.toHaveBeenCalled();
        expect(settings.setChallengeOverride).not.toHaveBeenCalled();
    });

    test('setSetting on an app-level key still writes it directly', () => {
        // apiTimeout is deliberately absent from the schema mocked in beforeEach — app-level
        // keys live outside SETTINGS_SCHEMA and must not be redirected to a global default.
        settings.setSetting.mockReturnValue(true);
        settings.getDefaultSettings.mockReturnValue(invalid({ app: { apiTimeout: 30 }, auth: {} }));

        setSetting('apiTimeout', '45');

        expect(settings.setSetting).toHaveBeenCalledWith('apiTimeout', 45);
        expect(settings.setGlobalDefault).not.toHaveBeenCalled();
    });

    test.each([
        ['0', 0, true],
        ['5', 5, false],
    ])('vision threads %s use the app setting result', (input, value, accepted) => {
        settings.getDefaultSettings.mockReturnValue(invalid({ app: { visionThreads: 1 }, auth: {} }));
        settings.setSetting.mockReturnValue(accepted);
        expect(setSetting('visionThreads', input)).toBe(accepted);
        expect(settings.setSetting).toHaveBeenCalledWith('visionThreads', value);
        expect(settings.setGlobalDefault).not.toHaveBeenCalled();
    });

    test('getSetting with a challengeId reads the effective value for that challenge', () => {
        settings.getEffectiveSetting.mockReturnValue(80);
        settings.getChallengeOverride.mockReturnValue(80);
        getSetting('exposure', '12345');
        expect(settings.getEffectiveSetting).toHaveBeenCalledWith('exposure', '12345');
    });

    test('resetSetting with a challengeId removes the override', () => {
        settings.removeChallengeOverride.mockReturnValue(true);
        expect(resetSetting('exposure', '12345')).toBe(true);
        expect(settings.removeChallengeOverride).toHaveBeenCalledWith('exposure', '12345');
    });

    test('resetSetting reports a rejected profile-aware override removal', () => {
        settings.removeChallengeOverride.mockReturnValue(false);

        expect(resetSetting('exposure', '12345')).toBe(false);
        expect(settings.removeChallengeOverride).toHaveBeenCalledWith('exposure', '12345');
    });
});

describe('CLI settings commands — challenge profiles', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('listProfiles reads the facade profiles map', () => {
        settings.getChallengeProfiles.mockReturnValue({ tactic: { exposure: 80 } });
        listProfiles();
        expect(settings.getChallengeProfiles).toHaveBeenCalled();
    });

    test("saveProfileFromChallenge snapshots that challenge's overrides", () => {
        settings.getChallengeOverrides.mockReturnValue({ exposure: 80, autoSubmit: true });
        settings.saveChallengeProfile.mockReturnValue(true);
        saveProfileFromChallenge('2-pic tactic', '12345');
        expect(settings.getChallengeOverrides).toHaveBeenCalledWith('12345');
        expect(settings.saveChallengeProfile).toHaveBeenCalledWith('2-pic tactic', {
            exposure: 80,
            autoSubmit: true,
        });
    });

    test('applyProfile delegates to applyChallengeProfile', () => {
        settings.applyChallengeProfile.mockReturnValue(true);
        applyProfile('2-pic tactic', '12345');
        expect(settings.applyChallengeProfile).toHaveBeenCalledWith('2-pic tactic', '12345');
    });

    test('deleteProfile delegates to deleteChallengeProfile', () => {
        settings.deleteChallengeProfile.mockReturnValue(true);
        deleteProfile('2-pic tactic');
        expect(settings.deleteChallengeProfile).toHaveBeenCalledWith('2-pic tactic');
    });

    // Time settings are stored in seconds but read as durations everywhere else. Printing
    // the bare number invited the wrong comparison: emergencySubmit 300 sitting next to
    // lastMinuteThreshold 10 reads as 300 > 10 when it is really 5 minutes vs 10 minutes.
    describe('formatSettingForLog annotates time settings', () => {
        beforeEach(() => {
            settings.SETTINGS_SCHEMA = invalid({
                emergencySubmit: { type: 'time', perChallenge: true, default: 300 },
                lastMinuteThreshold: { type: 'number', perChallenge: true, default: 10 },
            });
        });

        test('renders a duration alongside the stored seconds', () => {
            // The raw value is kept so it still round-trips through set-setting.
            expect(formatSettingForLog('emergencySubmit', 300)).toBe('300 (5m)');
            expect(formatSettingForLog('emergencySubmit', 3600)).toBe('3600 (1h 0m)');
        });

        test('marks the off sentinel rather than printing "<1m"', () => {
            expect(formatSettingForLog('emergencySubmit', 0)).toBe('0 (off)');
        });

        test('leaves non-time settings alone', () => {
            // Already expressed in minutes — annotating would be noise.
            expect(formatSettingForLog('lastMinuteThreshold', 10)).toBe('10');
        });

        test('leaves unknown keys alone', () => {
            expect(formatSettingForLog('somethingElse', 42)).toBe('42');
        });
    });

    test('command functions survive facade failures without throwing', () => {
        settings.getChallengeOverrides.mockReturnValue({});
        settings.saveChallengeProfile.mockReturnValue(false);
        settings.applyChallengeProfile.mockReturnValue(false);
        settings.deleteChallengeProfile.mockReturnValue(false);
        expect(() => saveProfileFromChallenge('p', '1')).not.toThrow();
        expect(() => applyProfile('ghost', '1')).not.toThrow();
        expect(() => deleteProfile('ghost')).not.toThrow();
    });
});

describe('CLI settings commands — autoJoinAfterHoursFromStart', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        settings.SETTINGS_SCHEMA = invalid({
            autoJoinAfterHoursFromStart: { type: 'number', perChallenge: true, default: 0 },
        });
    });

    test('720 h + 1 min is rejected as the global default', () => {
        settings.setGlobalDefault.mockReturnValue(false);
        expect(setSetting('autoJoinAfterHoursFromStart', String(720 + 1 / 60))).toBe(false);
        expect(settings.setGlobalDefault).toHaveBeenCalledWith('autoJoinAfterHoursFromStart', 720 + 1 / 60);
        expect(settings.setSetting).not.toHaveBeenCalled();
    });

    test('a normal value is accepted, applied as the global default and read back', () => {
        settings.setGlobalDefault.mockReturnValue(true);
        settings.getGlobalDefault.mockReturnValue(48);
        expect(setSetting('autoJoinAfterHoursFromStart', '48')).toBe(true);
        expect(settings.setGlobalDefault).toHaveBeenCalledWith('autoJoinAfterHoursFromStart', 48);
        expect(settings.getGlobalDefault).toHaveBeenCalledWith('autoJoinAfterHoursFromStart');
    });

    test('0 is accepted (the off sentinel)', () => {
        settings.setGlobalDefault.mockReturnValue(true);
        settings.getGlobalDefault.mockReturnValue(0);
        expect(setSetting('autoJoinAfterHoursFromStart', '0')).toBe(true);
        expect(settings.setGlobalDefault).toHaveBeenCalledWith('autoJoinAfterHoursFromStart', 0);
    });
});
