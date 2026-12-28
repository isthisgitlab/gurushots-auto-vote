/**
 * The format 2 setting-key renames and where they apply. In format 1 `autoFill*` / `emergencyFill*` named submitting a photo
 * while "fill" in the UI and in other keys named a currency; format 2 spells the photo submission "submit". Only keys
 * change, never values.
 */

import { isPlainObject } from '../../plainObject';

import type { V1Values } from './types';

/** Format 1 key to format 2 key. The currency keys (`autoExposureFill*`, `scheduledFill*`, ...) and `scenario` keep their names. */
const V1_KEY_RENAMES: Readonly<Record<string, string>> = Object.freeze({
    autoFill: 'autoSubmit',
    autoFillSchedule: 'autoSubmitSchedule',
    emergencyFill: 'emergencySubmit',
    protectUncertainAutoFills: 'protectUncertainAutoSubmits',
    fillWithoutTagMatch: 'submitWithoutTagMatch',
    notifyOnAutoFill: 'notifyOnAutoSubmit',
    notifyOnEmergencyFill: 'notifyOnEmergencySubmit',
    boostFillNew: 'boostNewSubmit',
    boostFillNewOnConflict: 'boostNewSubmitOnConflict',
    turboFillNew: 'turboNewSubmit',
    turboFillNewOnConflict: 'turboNewSubmitOnConflict',
});

const isRenamed = (key: string): boolean => Object.hasOwn(V1_KEY_RENAMES, key);

const V1_RENAME_TARGETS: ReadonlySet<string> = new Set(Object.values(V1_KEY_RENAMES));

/**
 * A copy of a map of a format 1 settings file with its renamed keys. Format 1 never read a key named like a rename
 * target (`autoSubmit`, ...), so such a key is a stray and goes, whether or not its format 1 counterpart is there.
 */
const renameV1Keys = (values: V1Values): V1Values =>
    Object.fromEntries(
        Object.entries(values)
            .filter(([key]) => !V1_RENAME_TARGETS.has(key))
            .map(([key, value]) => [isRenamed(key) ? V1_KEY_RENAMES[key] : key, value]),
    );

/**
 * A copy of `value` with its keys renamed when it is a plain object, else `value` itself.
 */
const renameV1Value = (value: unknown): unknown => (isPlainObject(value) ? renameV1Keys(value) : value);

/**
 * The name a stray format 2 key takes in a scenario phase's `settings`. Such a key made format 1 refuse the whole
 * document ("not a per-challenge setting"), so it is not dropped, which would make the document valid: under this
 * name no setting answers to it, so the document is refused.
 */
const V1_REFUSED_KEY_PREFIX = 'ignored by settings format 1: ';

const renamePhaseSettings = (settings: V1Values): V1Values => ({
    ...renameV1Keys(settings),
    ...Object.fromEntries(
        Object.keys(settings)
            .filter((key) => V1_RENAME_TARGETS.has(key))
            .map((key) => [`${V1_REFUSED_KEY_PREFIX}${key}`, settings[key]]),
    ),
});

/**
 * A scenario document of a format 1 settings file with the setting keys of every phase's `settings` renamed. It accepts
 * anything: what is not a scenario-shaped object comes back as it is, nothing throws, and the input is not changed.
 */
const renameV1ScenarioDocument = (doc: unknown): unknown => {
    if (!isPlainObject(doc) || !isPlainObject(doc.phases)) return doc;
    const phases = Object.fromEntries(
        Object.entries(doc.phases).map(([name, phase]) => [
            name,
            isPlainObject(phase) && isPlainObject(phase.settings)
                ? { ...phase, settings: renamePhaseSettings(phase.settings) }
                : phase,
        ]),
    );
    return { ...doc, phases };
};

export { V1_KEY_RENAMES, V1_REFUSED_KEY_PREFIX, renameV1Keys, renameV1ScenarioDocument, renameV1Value };
