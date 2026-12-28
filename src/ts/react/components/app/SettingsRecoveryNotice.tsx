import { useEffect, useState } from 'react';
import { useTranslation } from '@/contexts/TranslationContext';
import { usePlatformCapabilities } from '@/api/usePlatformCapabilities';
import { useIpcQuery } from '@/api/useIpcQuery';
import * as ipc from '@/api/ipc';

import type { IpcQueryTools } from '@/api/useIpcQuery';

type RecoveryCode = 'settings-unreadable' | 'settings-corrupt' | 'settings-import-failed' | 'settings-save-dropped';
// `cause` (a save the window gave up only): why the change was dropped — `conflict` (the background service wrote at
// the same time), `too-large` (past the size the store takes) or `storage` (the store refused it). Any other value,
// or none, is worded neutrally. `serial` (a save the window gave up only): which of the saves given up this was, so
// that a repeat of the same cause is a notice of its own. `blocking` (an import failure only): true while saves are
// refused (the file could not be tried just now), false once the defaults were stored in its place (`detail` is the
// reason the file itself cannot be imported).
type Recovery = {
    code: RecoveryCode;
    path: string;
    blocking?: boolean;
    detail?: string;
    cause?: string;
    serial?: number;
};

// What makes a notice the same notice: a dismissal holds for it and for no other (another code, another place, another
// cause, or another save given up).
const noticeKey = ({ code, path, cause, detail, serial }: Recovery): string =>
    JSON.stringify([code, path, cause, detail, serial]);

// The translation keys of each code's what happened / why / what next text.
const RECOVERY_KEYS: Record<RecoveryCode, { what: string; why: string; next: string }> = {
    'settings-unreadable': {
        what: 'notice.recoveryUnreadableWhat',
        why: 'notice.recoveryUnreadableWhy',
        next: 'notice.recoveryUnreadableNext',
    },
    'settings-corrupt': {
        what: 'notice.recoveryCorruptWhat',
        why: 'notice.recoveryCorruptWhy',
        next: 'notice.recoveryCorruptNext',
    },
    'settings-import-failed': {
        what: 'notice.recoveryImportWhat',
        why: 'notice.recoveryImportWhy',
        next: 'notice.recoveryImportNext',
    },
    'settings-save-dropped': {
        what: 'notice.recoveryDroppedWhat',
        why: 'notice.recoveryDroppedWhyUnknown',
        next: 'notice.recoveryDroppedNext',
    },
};

// The settled import failure (the defaults were stored in its place) has its own words, and names the reason.
const SETTLED_IMPORT_KEYS = {
    what: 'notice.recoveryImportSettledWhat',
    next: 'notice.recoveryImportSettledNext',
};

const DROPPED_WHY = new Map([
    ['conflict', 'notice.recoveryDroppedWhyConflict'],
    ['too-large', 'notice.recoveryDroppedWhyTooLarge'],
    ['storage', 'notice.recoveryDroppedWhyStorage'],
]);

// Where the settings are not a file the user can open (Android: app-private storage), the notice names no file and
// asks for no step on one.
const NO_FILE_KEYS: Partial<Record<RecoveryCode, { what?: string; why: string; next: string }>> = {
    'settings-unreadable': { why: 'notice.recoveryUnreadableWhyAndroid', next: 'notice.recoveryUnreadableNextAndroid' },
    'settings-corrupt': {
        what: 'notice.recoveryCorruptWhatAndroid',
        why: 'notice.recoveryCorruptWhyAndroid',
        next: 'notice.recoveryCorruptNextAndroid',
    },
    'settings-import-failed': {
        what: 'notice.recoveryImportWhatAndroid',
        why: 'notice.recoveryImportWhyAndroid',
        next: 'notice.recoveryImportNextAndroid',
    },
};

// The text keys of a notice: its code's, refined by what the platform and the state make true. A dropped save is
// worded by why it was dropped.
const keysFor = (recovery: Recovery, settingsFile: boolean) => {
    const keys = { ...RECOVERY_KEYS[recovery.code] };
    if (!settingsFile) Object.assign(keys, NO_FILE_KEYS[recovery.code]);
    if (recovery.code === 'settings-import-failed' && recovery.blocking === false) {
        // The defaults were stored in its place: saving works, and the notice names the reason.
        keys.what = settingsFile ? SETTLED_IMPORT_KEYS.what : 'notice.recoveryImportSettledWhatAndroid';
        keys.why =
            recovery.detail === 'migration-failed'
                ? 'notice.recoveryImportWhyMigration'
                : 'notice.recoveryImportWhyCorrupt';
        keys.next = settingsFile ? SETTLED_IMPORT_KEYS.next : 'notice.recoveryImportSettledNextAndroid';
    }
    if (recovery.code === 'settings-save-dropped') {
        keys.why = DROPPED_WHY.get(recovery.cause ?? '') ?? 'notice.recoveryDroppedWhyUnknown';
        if (recovery.cause === 'too-large') keys.next = 'notice.recoveryDroppedNextTooLarge';
    }
    return keys;
};

const fetchRecovery = () => ipc.getSettingsRecovery();

// A read that fails, or answers something this build has no wording for, shows nothing: the notice is advice, and
// the settings themselves still work or fail visibly on their own.
const applyRecovery = (
    result: Awaited<ReturnType<typeof fetchRecovery>>,
    { setData }: Pick<IpcQueryTools<Recovery | null, Error>, 'setData'>,
) => {
    const recovery = result?.success ? result.recovery : null;
    setData(recovery && recovery.code in RECOVERY_KEYS ? recovery : null);
};

/**
 * Tells the user when their stored settings are not in use or were set aside: a damaged file moved aside (with where
 * the copy went) and the defaults in its place; a file that cannot be read; a settings.json that could not be imported
 * (saving is off until it can be, or the defaults were stored in its place); or a change the window could not save.
 * What happened, why, what next; dismissable until the notice goes away. It reads again on every settings
 * change, which is how a save given up later (or one that lands after) reaches it.
 */
export function SettingsRecoveryNotice() {
    const { t } = useTranslation();
    const { settingsFile } = usePlatformCapabilities();
    const { data: recovery } = useIpcQuery(fetchRecovery, {
        initialData: null as Recovery | null,
        apply: applyRecovery,
        subscribe: true,
    });
    const [dismissedKey, setDismissedKey] = useState<string | null>(null);
    // A notice that went away and comes back is a new one.
    useEffect(() => {
        if (!recovery) setDismissedKey(null);
    }, [recovery]);

    // A landmark only while there is something in it: an empty one is noise for a screen reader.
    if (!recovery || dismissedKey === noticeKey(recovery)) return null;
    const keys = keysFor(recovery, settingsFile);
    // The damaged copy cannot be read as settings, so a logout cannot take the sign-in out of it: it may still hold it.
    const keepsSignIn = recovery.code === 'settings-corrupt';
    return (
        <div role="region" aria-label={t('notice.recoveryRegion')}>
            <div role="alert" className="alert alert-warning mb-4 text-sm items-start">
                <div className="flex-1 space-y-2">
                    <p className="font-semibold">{t(keys.what)}</p>
                    <p className="break-words">{t(keys.why, { path: recovery.path })}</p>
                    {keepsSignIn && (
                        <p className="break-words">
                            {t(settingsFile ? 'notice.recoverySignInKept' : 'notice.recoverySignInKeptAndroid')}
                        </p>
                    )}
                    <p className="break-words">{t(keys.next, { path: recovery.path })}</p>
                </div>
                <button
                    type="button"
                    className="btn btn-sm max-sm:min-h-10"
                    onClick={() => setDismissedKey(noticeKey(recovery))}
                >
                    {t('errors.dismiss')}
                </button>
            </div>
        </div>
    );
}
