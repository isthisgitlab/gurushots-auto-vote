/**
 * Setting-shaped types shared by the settings modules and the renderer. Type-only: nothing here exists at runtime. The
 * shape of the persisted configuration itself is in ./config.
 *
 * loadSettings (settings/persistence.ts) validates the stored configuration: `app` and `auth` values of the wrong
 * type, containers of the wrong kind, and setting values their schema rejects are dropped for the defaults, so those
 * are typed as the defaults write them. Rules, profiles and scenarios are validated by the modules that read them, so
 * their contents are typed loosely — `unknown` values the reader narrows.
 */

import type { SettingKey, SettingValues } from '../settings/schema';
import type { ConfigAuthV2, ConfigV2 } from './config';
import type { Quantity } from './scenario';

/** A plain object whose values are not trusted yet (hand-edited file, IPC payload). */
export type LooseRecord = { [key: string]: unknown };

/** A sparse map of challenge setting values keyed by SETTINGS_SCHEMA key. */
export type ChallengeValues = Record<string, unknown>;

/**
 * The value a schema-keyed getter returns: the key's schema value type for a
 * known literal key, `unknown` for a key only known at runtime.
 */
export type SettingValueOf<K extends string> = K extends SettingKey ? SettingValues[K] : unknown;

/** Where a scenario phase overlay may write a setting: one challenge, or the whole installation. */
export type ScenarioScope = 'challenge' | 'installation';

/** The one class every named configuration key belongs to. */
export type SettingDisposition =
    | 'challengePolicy'
    | 'accountPolicy'
    | 'appPreference'
    | 'devicePreference'
    | 'lifecycleControl'
    | 'internalState';

/** Who may change a setting outside a scenario overlay. */
type SettingCapabilityOwner =
    | 'challenge'
    | 'installation'
    | 'device'
    | 'controller'
    | 'window'
    | 'onboarding'
    | 'updates'
    | 'authentication';

/**
 * What an expression reads a setting as. A number with a time unit is stored in that unit and converts to a duration
 * in seconds when it is read into an expression; every other number keeps its stored value and names what it counts.
 * `other` is a value with no expression form (a schedule, photos, window geometry, milliseconds).
 */
export type ScenarioValueDescriptor =
    | { kind: 'boolean' }
    | { kind: 'number'; quantity: 'duration'; unit: 'seconds' | 'minutes' | 'hours' }
    | { kind: 'number'; quantity: Exclude<Quantity, 'duration'> }
    | { kind: 'string' }
    | { kind: 'enum'; values: readonly string[] }
    | { kind: 'list' }
    | { kind: 'other' };

/**
 * How one setting is classified: `read` is the value itself or a restricted projection of it, `phaseWrite` the scopes a
 * phase overlay may write (none: no overlay may), and `restriction` the plain reason when none may.
 */
export type ScenarioSettingClass = {
    disposition: SettingDisposition;
    read: 'value' | 'projection';
    phaseWrite: readonly ScenarioScope[];
    owner: SettingCapabilityOwner;
    restriction?: string;
};

/**
 * What a scenario may do with one setting: its class, and the value descriptor of what it holds.
 */
export type ScenarioSettingCapability = ScenarioSettingClass & { value: ScenarioValueDescriptor };

/**
 * The keys of the `app` block that are not schema keys: the form settings of the shared UI defaults, plus the mock
 * switch, the onboarding flag and the window geometry. Listed out because `keyof ConfigApp` carries an index
 * signature that cannot check coverage.
 */
export type AppExtraKey =
    | 'theme'
    | 'language'
    | 'timezone'
    | 'customTimezones'
    | 'stayLoggedIn'
    | 'apiTimeout'
    | 'checkFrequencyMin'
    | 'checkFrequencyMax'
    | 'apiMaxRetries'
    | 'apiRetryBaseDelayMs'
    | 'visionThreads'
    | 'mock'
    | 'onboardingCompleted'
    | 'windowBounds';

/** Every named configuration key: the schema keys and the app keys outside the schema. */
export type CapabilityKey = SettingKey | AppExtraKey;

/** One row of the serialized capability projection. */
export type ScenarioCapabilityRow = ScenarioSettingCapability & { key: CapabilityKey };

/**
 * The capability catalogue as plain JSON: one row per key, sorted by key, and the remote-access switch described
 * apart because it is not a configuration key. It never carries key material.
 */
export type ScenarioCapabilityProjection = {
    settings: ScenarioCapabilityRow[];
    remoteEnabled: ScenarioSettingCapability;
};

/** A challenge id as callers hold it: the API's string, or a number from older paths. */
export type ChallengeIdInput = string | number | null | undefined;

export interface WindowBounds {
    x?: number;
    y?: number;
    width: number;
    height: number;
}

export type WindowType = 'login' | 'main';

/**
 * One stored challenge rule (`challengeSettings.titleRules[n]`), as
 * sanitizeTitleRule writes it. Inline overrides (TITLE_RULE_INLINE_KEYS) sit on
 * the rule itself, hence the index signature.
 */
export interface TitleRule {
    /** Display-only label shown in the editor's dropdown and logs; never matched against and not part of the de-dupe identity. */
    name?: string;
    title?: string;
    titles?: string[];
    match?: string;
    titleMatchModes?: string[];
    challengeTag?: string;
    type?: string;
    pics?: number;
    minHours?: number;
    maxHours?: number;
    /** Strict 'HH:MM': the end time the challenge card shows, in the app timezone, any date. With `closesAtTimes`, the first of them. */
    closesAt?: string;
    /** Every end time a rule closing at any one of matches, written only when there are two or more; `closesAt` is the first. */
    closesAtTimes?: string[];
    profile?: string;
    mustIncludeTags?: string[];
    shouldIncludeTags?: string[];
    [key: string]: unknown;
}

/** A challenge (or the id-only stand-in built from the facts cache) that rules match against. */
export interface RuleMatchChallenge {
    id?: string | number;
    title?: unknown;
    tags?: unknown;
    type?: unknown;
    max_photo_submits?: unknown;
    start_time?: unknown;
    close_time?: unknown;
}

/**
 * The rule a value comes from: its title when it has one, and its 1-based place in the rule list
 * (the renderer words an untitled one as "rule #n", in the UI's language). `viaProfile` marks a
 * value the rule's profile supplies rather than one the rule sets itself.
 */
export interface RuleSource {
    title?: string;
    index: number;
    viaProfile?: boolean;
}

/**
 * What a challenge's matching rules contribute, as the renderer reads it (`get-title-profile`):
 * the one profile they apply, whether this challenge suppresses it, the sparse value map with and
 * without the profile layer, and — per key — the rule each value comes from, one map per layer.
 */
export interface TitleRuleInfo {
    profile: { name: string; values: ChallengeValues } | null;
    /** A manually applied profile stands in for the rule's profile. */
    suppressed: boolean;
    /** Every matching rule's inline values and the applied profile's, first match winning. */
    ruleValues: ChallengeValues;
    /** The inline values alone (what still applies with the profile suppressed). */
    inlineValues: ChallengeValues;
    /** Key -> the rule its value comes from in `ruleValues`: the layer that runs while the profile applies. */
    ruleSources: Record<string, RuleSource>;
    /** Key -> the rule that set it in `inlineValues`: the layer that runs once the profile is suppressed. */
    inlineSources: Record<string, RuleSource>;
}

/** The bounded match facts remembered for one active challenge. */
export interface ChallengeFacts {
    tags: string[];
    type?: string;
    max_photo_submits?: number | null;
    start_time?: number | null;
    close_time?: number | null;
}

/** Which Boost or Turbo a pinned photo is for. */
export type EntryPinKind = 'boost' | 'turbo';

/** The photos one challenge pins for Boost and Turbo (entry ids); a missing key is no pin. */
export type EntryPinRecord = { [K in EntryPinKind]?: string };

/**
 * What `setEntryPin` did: `ok`; `invalid` (an argument was refused); `cap` (a new challenge over the pin cap);
 * `write-failed` (the settings file could not be written).
 */
export type EntryPinResult = 'ok' | 'invalid' | 'cap' | 'write-failed';

/** A challenge's pins as read back: the pinned entry id per feature, null = no pin. */
export type EntryPins = Record<EntryPinKind, string | null>;

/** The sign-in keys of the configuration: the only keys of `auth`, addressed by name through getSetting / setSetting. */
export type AuthKey = keyof ConfigAuthV2;

/**
 * The settings a renderer sees: the configuration without its `auth` block (the token, the API headers and the last
 * user name never leave the main process), plus whether a token exists.
 */
export type RendererSettings = Omit<ConfigV2, 'auth'> & { hasToken: boolean };

/** The Android headless-service bridge to the native settings store. */
export interface AndroidHeadlessStore {
    read(): string | null;
    /**
     * Saves the settings blob only if it still holds what `read` last answered, under the lock the app window's plugin
     * takes too. `false` when it did not: the blob changed since that read (read it again and make the change on it),
     * or the native store refused the value. No answer counts as written.
     */
    write(data: string): boolean | void;
    /**
     * Why the latest `write` was refused: `too-large` (past the size the native store takes), `conflict` (the blob
     * changed since the last `read`), `refused` (the store or the commit failed); '' when it was not refused.
     */
    lastWriteRefusal?(): 'too-large' | 'conflict' | 'refused' | '';
    readKey?(key: string): string | null;
    /** `true` when the native side persisted the value. Anything else (`false`, or no answer) is not a write a strict
     *  store takes for one. */
    writeKey?(key: string, data: string): boolean | void;
    /**
     * Saves `data` only if the key still holds what the caller read (`expected`; '' when nothing was stored), under the
     * lock the app window's plugin takes too. `true` only when it was saved.
     */
    compareAndWriteKey?(key: string, expected: string, data: string): boolean;
}

/**
 * The native side of one settings key: read it (the text the next write is a change of), and save a change of it.
 * One settings key reached through the bridge's keyed calls (`readKey` / `compareAndWriteKey`) takes this shape, with
 * the semantics of the dedicated `read` / `write` pair: a write saves only while the key still holds what the latest
 * read of it answered.
 */
export type HeadlessSettingsBridge = Pick<AndroidHeadlessStore, 'read' | 'write' | 'lastWriteRefusal'>;
