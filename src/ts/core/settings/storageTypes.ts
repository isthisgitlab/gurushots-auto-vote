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

/** How a queued Capacitor write ended: `written` (Preferences holds the text) or `failed` (nothing was written). */
export type QueuedWriteOutcome = 'written' | 'failed';

/**
 * What a `write` came to: `ok` (the text is saved, or shown by the cache and queued), and, where the save is only
 * queued (the Android app window), `landed`, which says how the queued write ended once it has: until then the text is
 * shown by the cache, and nothing that depends on it being stored may be done.
 */
export type WriteResult = { ok: boolean; landed?: Promise<QueuedWriteOutcome> };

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
