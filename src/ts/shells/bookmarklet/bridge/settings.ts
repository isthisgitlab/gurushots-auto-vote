import type { IpcHandler } from '../../../core/ipc/invokeHandler';

const settingsChannels = [
    'get-settings',
    'get-setting',
    'set-setting',
    'save-settings',
    'get-settings-schema',
    'get-validation-error',
    'get-global-default',
    'set-global-default',
    'get-challenge-override',
    'set-challenge-override',
    'set-challenge-overrides',
    'remove-challenge-override',
    'get-effective-setting',
    'get-title-rules',
    'set-title-rules',
    'get-title-profile',
    'get-entry-pins',
    'set-entry-pin',
    'get-challenge-overrides',
    'replace-challenge-overrides',
    'get-challenge-profiles',
    'save-challenge-profile',
    'delete-challenge-profile',
    'apply-challenge-profile',
    'reset-setting',
    'reset-global-default',
    'reset-all-global-defaults',
    'reset-all-settings',
    'is-setting-modified',
    'is-global-default-modified',
    'get-scenarios',
    'check-scenario',
    'save-scenario',
    'rename-scenario',
    'delete-scenario',
    'preview-scenario-import',
    'import-scenario',
    'export-scenario',
    'get-scenario-status',
    'reset-scenario-state',
    'reset-all-scenario-state',
    'dry-run-scenario',
    'simulate-scenario',
    'get-scenario-capabilities',
    'get-scenario-snapshot',
    'get-installation-scenario',
    'list-simulation-subjects',
    'set-installation-scenario',
    'pause-scenario',
    'resume-scenario',
    'clear-scenario-assignment',
    'get-photo-pools',
    'get-phase-profiles',
    'set-photo-pool',
    'create-photo-pool',
    'delete-photo-pool',
    'rename-photo-pool',
    'get-effective-entry-pins',
    'get-scenario-request-status',
    'begin-scenario-request',
    'finish-scenario-request',
    'get-environment-info',
    'get-effective-installation-settings',
    'get-effective-presentation',
    'get-stop-status',
    'scenario-stop-fence',
    'record-full-stop',
    'arm-autovote',
    'arm-if-allowed',
    'withdraw-installation',
    'rearm-installation',
    'get-account-wake',
    'get-cadence-inputs',
    'get-deadline-actions',
] as const;

type BookmarkletSettingsChannel = (typeof settingsChannels)[number];
export type BookmarkletSettingsHandlers = Partial<Record<BookmarkletSettingsChannel, IpcHandler>>;
export type WithAccountLease = <T>(run: () => Promise<T>) => Promise<T | null>;

export const createBookmarkletSettingsHandlers = async (
    shared: BookmarkletSettingsHandlers,
    withLease: WithAccountLease,
    initialize: () => Promise<void>,
): Promise<BookmarkletSettingsHandlers> => {
    const guarded = async <T>(run: () => Promise<T>): Promise<T> => {
        const result = await withLease(async () => {
            try {
                return { ok: true as const, value: await run() };
            } catch (error) {
                return { ok: false as const, error };
            }
        });
        if (result === null) throw new Error('Account lease unavailable');
        if (!result.ok) throw result.error;
        return result.value;
    };
    await guarded(initialize);
    const handlers: BookmarkletSettingsHandlers = {};
    for (const channel of settingsChannels) {
        const handler = shared[channel];
        if (handler) {
            handlers[channel] = (event, ...args: never[]) => guarded(async () => handler(event, ...args));
        }
    }
    return handlers;
};
