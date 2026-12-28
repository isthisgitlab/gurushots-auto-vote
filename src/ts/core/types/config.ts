/**
 * Shapes of the configuration (`config.json`, `version: 2`). Type-only: nothing here exists at runtime. Loading the file
 * (settings/persistence.ts) validates it and fills what it lacks, which makes the `ConfigV2` the whole app reads and
 * writes.
 *
 * Setting values are stored as the settings facade validates them on read; here they are `unknown` because the
 * file is hand-editable and nothing is validated until it is read.
 */

import type { getUiDefaultSettings } from '../settings/uiDefaults';
import type { INSTALLATION_EXECUTORS } from '../settings/loadValidation';
import type { TitleRule, WindowBounds, WindowType } from './settings';

/** A sparse map of setting values keyed by setting name. */
type SettingValuesV2 = Record<string, unknown>;

/** The sign-in state, for the main process only; a renderer never sees it. */
export interface ConfigAuthV2 {
    token: string;
    apiHeaders: Record<string, string>;
    lastUsername: string;
}

/** The photos one challenge pins for Boost and Turbo (entry ids); a missing key is no pin. */
interface ChallengePinsV2 {
    boost?: string;
    turbo?: string;
}

/**
 * Everything stored for one challenge id. A field is present only when `settings.json` held something for the id: `values` iff
 * it had a per-challenge entry (an empty `{}` included), `suppressRuleProfile` iff its rule profile was suppressed,
 * `pins` iff it had a pin record.
 */
interface ChallengeRecordV2 {
    values?: SettingValuesV2;
    suppressRuleProfile?: true;
    pins?: ChallengePinsV2;
}

/**
 * App preferences: language, theme, timezone, check frequency, window bounds, UI flags, and the app-state flags with
 * no settings section (`autovoteRunning`, `skipUpdateVersion`, ...). A load fills every key below; any other key a
 * file holds is kept as it is.
 */
export interface ConfigApp extends ReturnType<typeof getUiDefaultSettings> {
    mock: boolean;
    onboardingCompleted: boolean;
    windowBounds: Record<WindowType, WindowBounds>;
    [key: string]: unknown;
}

/** The runtime that runs the installation scenario (see `ConfigV2.installationScenario`). */
export type InstallationExecutor = (typeof INSTALLATION_EXECUTORS)[number];

/**
 * The one scenario the user selected for the whole installation, and who runs it. `generation` counts the changes of
 * the assignment and of its owner: the scenario's progress record holds the same count, and a write made under an
 * older one is refused (settings/scenarioLifecycle.ts).
 */
export interface InstallationScenarioV2 {
    scenario: string;
    executor: InstallationExecutor;
    generation: number;
}

/** The whole configuration, loaded: validated, with every container and every `app` key present. */
export interface ConfigV2 {
    version: 2;
    app: ConfigApp;
    auth: ConfigAuthV2;
    /** The global defaults of the per-challenge settings. */
    defaults: SettingValuesV2;
    /** Named setting sets. A value that is not an object is kept as stored (it is unusable). */
    profiles: Record<string, unknown>;
    /** Normalized names of the intent profiles already seeded once. */
    seededProfiles: string[];
    /** Scenario name to stored scenario document (validated when read). */
    scenarios: Record<string, unknown>;
    /** The challenge rules in precedence order, as stored; an entry that is not an object is kept (it matches nothing). */
    rules: TitleRule[];
    /** Challenge id to what is stored for it. */
    challenges: Record<string, ChallengeRecordV2>;
    /**
     * Named photo pools of this account: pool name to its photo ids, in order (a scenario phase's `photoPool` names one). Never
     * part of a scenario export. A malformed pool is dropped by a load.
     */
    photoPools?: Record<string, string[]>;
    /** The scenario selected for the installation and its owner; absent: none. A malformed one is dropped by a load. */
    installationScenario?: InstallationScenarioV2;
    /**
     * Counts the changes of the scenario collection (a save, an import over a name, a rename, a delete); absent: 0
     * before the first. Not validated by a load: a malformed one blocks scenario changes, it is never read as 0.
     */
    scenarioDefinitionsRevision?: number;
}
