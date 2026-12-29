/**
 * The types `createSettingsFile` (storage.ts) passes around: the options a settings file is created with, and the
 * results of its writes and quarantine. The per-file state and its write-protocol transitions live in the webview
 * family's settingsFileProtocol.ts. Type-only module — no runtime code.
 */

/**
 * What moving an unusable settings value aside came to: where it went, or why it did not. Where the move is only queued
 * (the Android app window) `moved` says later whether it was made.
 */
export type QuarantineResult = { ok: true; path: string; moved?: Promise<boolean> } | { ok: false; error: string };

/** What a `write` came to: `ok` where the text is saved or, in the Android app window, shown by the cache and queued. */
export type WriteResult = { ok: boolean };

export type SettingsFileOptions = {
    /** the file in the user-data directory */
    fileName: string;
    /** the Preferences key (Capacitor) and the native bridge key (Android) */
    prefKey: string;
    /** the full path of the file, read at call time */
    filePath: () => string;
    /** a change made again on the text the other Android context saved meanwhile */
    rebase: (base: string | null, ours: string, theirs: string | null) => string;
};
