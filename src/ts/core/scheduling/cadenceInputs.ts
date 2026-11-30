/** Settings the local renderer needs after selecting the challenges for a cadence decision. */
export const CADENCE_SETTING_KEYS = [
    'lastMinuteThreshold',
    'useScheduledFill',
    'scheduledFillTime',
    'scheduledFillBeforeEnd',
    'autoSubmit',
    'manualPhotosOnly',
    'autoSubmitTime',
    'autoSubmitWindowMinutes',
    'autoSubmitSchedule',
    'voteBeforeFinalWindow',
    'useFinalWindowExposure',
    'voteBeforeFinalWindowLeadMin',
    'finalWindowDuration',
    'voteBeforeBoost',
    'autoBoost',
    'onlyBoost',
    'voteBeforeBoostLeadMin',
    'boostTime',
    'keyUnlockedBoostTime',
    'autoKeyUnlock',
    'autoKeyAfterStart',
    'autoKeyBeforeEnd',
    'autoKeyAfterPercent',
    'autoSwap',
    'autoSwapAfterStart',
    'autoSwapBeforeEnd',
    'autoSwapAfterPercent',
    'autoExposureFill',
    'autoExposureFillAfterStart',
    'autoExposureFillBeforeEnd',
    'autoExposureFillAfterPercent',
] as const;

export type CadenceSettingKey = (typeof CADENCE_SETTING_KEYS)[number];
export type CadenceValues = Partial<Record<CadenceSettingKey, unknown>>;
export const MAX_CADENCE_INPUT_IDS = 128;
