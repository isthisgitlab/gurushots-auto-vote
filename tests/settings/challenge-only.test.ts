/**
 * The challengeOnly schema flag: a flagged key has NO global value. A stored
 * global value is ignored, setGlobalDefault refuses it, and only a
 * per-challenge override or a title profile can change it. No shipped key
 * carries the flag today, so each case temporarily flags `autoSwap`.
 *
 * Drives the in-memory headless-store seam (same as override-auto-clear.test.ts)
 * so the facade's loadSettings/saveSettings round-trip without touching fs.
 */

import { installHeadlessStore, removeHeadlessStore } from '../helpers/headlessStore';
import type { MemoryStore } from '../helpers/headlessStore';
import type { SettingsSchemaEntry } from '../../src/ts/core/settings/schema';
import settings = require('../../src/ts/core/settings');
import { isConfig } from '../helpers/storedShapes';
import { parseJsonAs } from '../helpers/parseJson';

describe('challengeOnly settings', () => {
    const { SETTINGS_SCHEMA } = settings;
    const challengeId = '4242';
    let store: MemoryStore;
    beforeEach(() => {
        store = installHeadlessStore();
        settings.rememberChallengeTitles([]);
        (SETTINGS_SCHEMA.autoSwap as SettingsSchemaEntry).challengeOnly = true;
    });
    afterEach(() => {
        delete (SETTINGS_SCHEMA.autoSwap as SettingsSchemaEntry).challengeOnly;
        removeHeadlessStore();
    });

    test('the schema defaults load configuration once and preserve stored falsy and challenge-only values', () => {
        expect(settings.setGlobalDefault('autoBoost', false)).toBe(true);
        expect(settings.setGlobalDefault('exposureTarget', 0)).toBe(true);
        const raw = parseJsonAs(store.value!, isConfig);
        raw.defaults.autoSwap = true;
        delete raw.defaults.exposure;
        store.value = JSON.stringify(raw);
        store.read.mockClear();

        const defaults = settings.getGlobalDefaults();

        expect(store.read).toHaveBeenCalledTimes(1);
        expect(defaults.autoBoost).toBe(false);
        expect(defaults.exposureTarget).toBe(0);
        expect(defaults.exposure).toBe(SETTINGS_SCHEMA.exposure.default);
        expect(defaults.autoSwap).toBe(SETTINGS_SCHEMA.autoSwap.default);
    });

    test('setGlobalDefault refuses a challengeOnly key', () => {
        expect(settings.setGlobalDefault('autoSwap', true)).toBe(false);
        expect(settings.getGlobalDefault('autoSwap')).toBe(false);
        expect(settings.getEffectiveSetting('autoSwap', challengeId)).toBe(false);
    });

    test('a stored global value (hand-edited / older build) is ignored everywhere', () => {
        settings.setGlobalDefault('exposure', 90);
        const raw = parseJsonAs(store.value!, isConfig);
        raw.defaults.autoSwap = true;
        store.value = JSON.stringify(raw);
        expect(settings.getGlobalDefault('autoSwap')).toBe(false);
        expect(settings.getEffectiveSetting('autoSwap', challengeId)).toBe(false);
        expect(settings.getEffectiveSetting('autoSwap')).toBe(false);
        // The inherited baseline is the schema default, not the ignored global
        // value, so enabling it on the challenge stores a real override.
        expect(settings.setChallengeOverride('autoSwap', challengeId, true)).toBe(true);
        expect(settings.getChallengeOverride('autoSwap', challengeId)).toBe(true);
        expect(settings.getEffectiveSetting('autoSwap', '9999')).toBe(false);
    });
});
