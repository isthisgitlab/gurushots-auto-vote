import type * as Settings from '../../../core/settings';

export interface ActiveLimits {
    exposure: number[];
    target: number[];
    finalExposure: number[];
    finalTarget: number[];
    finalWindow: boolean[];
    finalWindowDuration: number[];
    lastMinuteThreshold: number[];
    voteOnlyInLastMinute: boolean[];
    voteBeforeFinalWindow: boolean[];
    voteBeforeFinalWindowLeadMin: number[];
}

export function readActiveLimits(settings: typeof Settings, ids: Array<string | null>): ActiveLimits {
    const unique = <T>(values: T[]): T[] => [...new Set(values)];
    return {
        exposure: unique(ids.map((id) => settings.getEffectiveSetting('exposure', id))),
        target: unique(ids.map((id) => settings.getEffectiveSetting('exposureTarget', id))),
        finalExposure: unique(ids.map((id) => settings.getEffectiveSetting('finalWindowExposure', id))),
        finalTarget: unique(ids.map((id) => settings.getEffectiveSetting('finalWindowExposureTarget', id))),
        finalWindow: unique(ids.map((id) => settings.getEffectiveSetting('useFinalWindowExposure', id))),
        finalWindowDuration: unique(ids.map((id) => settings.getEffectiveSetting('finalWindowDuration', id))),
        lastMinuteThreshold: unique(ids.map((id) => settings.getEffectiveSetting('lastMinuteThreshold', id))),
        voteOnlyInLastMinute: unique(ids.map((id) => settings.getEffectiveSetting('voteOnlyInLastMinute', id))),
        voteBeforeFinalWindow: unique(ids.map((id) => settings.getEffectiveSetting('voteBeforeFinalWindow', id))),
        voteBeforeFinalWindowLeadMin: unique(
            ids.map((id) => settings.getEffectiveSetting('voteBeforeFinalWindowLeadMin', id)),
        ),
    };
}
