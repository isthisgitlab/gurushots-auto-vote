/**
 * WebView resolvers for the shared cadence math, over a batch of effective
 * settings and scenario states, plus the account wake read. The controller
 * (src/ts/core/autovote/controller.ts) injects them into the shared cadence chain
 * (src/ts/core/scheduling/cadenceChain.ts) and the loop and math stay written
 * once.
 *
 * Node resolves values in process. WebView uses the captured values for the
 * same wake rules, including the manual-only currency gate.
 */

import { MAX_CADENCE_INPUT_IDS } from '../scheduling/cadenceInputs';
import { errorMessage } from '../errorMessage';

import type { AutovoteHost } from './controller';
import type { CadenceSettingKey } from '../scheduling/cadenceInputs';
import type { CadenceReaders } from '../scheduling/cadenceChain/types';
import type { Challenge } from '../types/gurushots';
import type {
    ResolveThreshold,
    ResolveFinalWindowTopUp,
    ResolveBoostPrefill,
    ResolveCurrencyAuto,
    ResolveScenarioWake,
    ResolveAutoSubmitClock,
    ResolveAutoSubmitSchedule,
    ResolveAccountWake,
} from '../scheduling/thresholdWindow';
import type { ResolveScheduledFill } from '../scheduling/scheduledFill';
import type { RuleTiming } from '../voting/currencyAuto';

/** The per-challenge resolvers the shared cadence decision consumes. */
export interface CadenceResolvers {
    resolveThreshold: ResolveThreshold;
    resolveScheduledFill: ResolveScheduledFill;
    resolveAutoSubmitClock: ResolveAutoSubmitClock;
    resolveAutoSubmitSchedule: ResolveAutoSubmitSchedule;
    resolveFinalWindowTopUp: ResolveFinalWindowTopUp;
    resolveBoostPrefill: ResolveBoostPrefill;
    resolveCurrencyAuto: ResolveCurrencyAuto;
    resolveScenarioWake: ResolveScenarioWake;
    resolveAccountWake: ResolveAccountWake;
}

type CadenceRow = Extract<Awaited<ReturnType<AutovoteHost['getCadenceInputs']>>, { success: true }>['rows'][number];

type ResolverHost = Pick<AutovoteHost, 'getAccountWake'> & {
    getEffectiveSetting: (key: CadenceSettingKey, challengeId: string) => unknown | Promise<unknown>;
    getScenarioStatus: (challengeId: string) => CadenceRow['status'] | Promise<CadenceRow['status']>;
};

/**
 * One currency rule's three timing conditions, read over IPC, batched; null
 * when the rule is off.
 */
const currencyTimingOf = async (
    host: ResolverHost,
    enableKey: 'autoKeyUnlock' | 'autoSwap' | 'autoExposureFill',
    prefix: 'autoKey' | 'autoSwap' | 'autoExposureFill',
    challengeId: string,
): Promise<RuleTiming | null> => {
    const [enabled, afterStart, beforeEnd, afterPercent] = await Promise.all([
        host.getEffectiveSetting(enableKey, challengeId),
        host.getEffectiveSetting(`${prefix}AfterStart`, challengeId),
        host.getEffectiveSetting(`${prefix}BeforeEnd`, challengeId),
        host.getEffectiveSetting(`${prefix}AfterPercent`, challengeId),
    ]);
    return enabled === true
        ? { afterStartSec: Number(afterStart), beforeEndSec: Number(beforeEnd), afterPercent: Number(afterPercent) }
        : null;
};

const resolveAutoSubmitClock = async (host: ResolverHost, challengeId: string) => {
    const [enabled, manualPhotosOnly, times, windowMinutes] = await Promise.all([
        host.getEffectiveSetting('autoSubmit', challengeId),
        host.getEffectiveSetting('manualPhotosOnly', challengeId),
        host.getEffectiveSetting('autoSubmitTime', challengeId),
        host.getEffectiveSetting('autoSubmitWindowMinutes', challengeId),
    ]);
    return { enabled: enabled === true, manualPhotosOnly: manualPhotosOnly === true, times, windowMinutes };
};

const resolveAutoSubmitSchedule = async (
    host: ResolverHost,
    challengeId: string,
): Promise<Awaited<ReturnType<ResolveAutoSubmitSchedule>>> => {
    const [enabled, manualPhotosOnly, schedule, status] = await Promise.all([
        host.getEffectiveSetting('autoSubmit', challengeId),
        host.getEffectiveSetting('manualPhotosOnly', challengeId),
        host.getEffectiveSetting('autoSubmitSchedule', challengeId),
        host.getScenarioStatus(challengeId),
    ]);
    if (!Array.isArray(schedule)) throw new Error('Auto-submit schedule is unavailable.');
    // The schedule the phase's owner published for the phase the challenge is in, while it is valid: the deadlines are worked out
    // from it. (The main process re-checks the whole publication where a photo is actually submitted; this only places a wake.)
    const state = status?.state;
    const published = state?.published;
    const nowSec = Math.floor(Date.now() / 1000);
    const resolved =
        published &&
        published.phase === state?.phase &&
        (published.validUntil === null || published.validUntil > nowSec)
            ? published.schedules?.submit
            : undefined;
    return {
        enabled: enabled === true,
        manualPhotosOnly: manualPhotosOnly === true,
        schedule: schedule as Awaited<ReturnType<ResolveAutoSubmitSchedule>>['schedule'],
        ...(resolved ? { resolved } : {}),
    };
};

/**
 * Build the WebView resolvers over captured values. The main process resolves
 * the schema-validated settings and the guards mirror nodeResolvers.ts.
 */
export const createResolvers = (host: ResolverHost): CadenceResolvers => ({
    resolveThreshold: async (challengeId: string) =>
        (await host.getEffectiveSetting('lastMinuteThreshold', challengeId)) as number,

    // scheduledFill.ts validates both trigger lists. Preserve every entry for its cadence cap.
    resolveScheduledFill: async (challengeId: string) => {
        const [enabled, timesOfDay, beforeEndSecs] = await Promise.all([
            host.getEffectiveSetting('useScheduledFill', challengeId),
            host.getEffectiveSetting('scheduledFillTime', challengeId),
            host.getEffectiveSetting('scheduledFillBeforeEnd', challengeId),
        ]);
        return { enabled: enabled === true, timesOfDay, beforeEndSecs };
    },

    resolveAutoSubmitClock: (challengeId: string) => resolveAutoSubmitClock(host, challengeId),

    resolveAutoSubmitSchedule: (challengeId: string) => resolveAutoSubmitSchedule(host, challengeId),

    // Pre-final-window top-up cadence cap. Enabled when both the final-window feature and this
    // opt-in are on — matching nodeResolvers.ts and the rule engine's gate.
    // durationSec is the configurable final-window length;
    // thresholdWindow/leadWindows.ts re-guards it.
    resolveFinalWindowTopUp: async (challengeId: string) => {
        const [voteBeforeFinalWindow, useFinalWindowExposure, leadMin, durationSec] = await Promise.all([
            host.getEffectiveSetting('voteBeforeFinalWindow', challengeId),
            host.getEffectiveSetting('useFinalWindowExposure', challengeId),
            host.getEffectiveSetting('voteBeforeFinalWindowLeadMin', challengeId),
            host.getEffectiveSetting('finalWindowDuration', challengeId),
        ]);
        return {
            enabled: voteBeforeFinalWindow === true && useFinalWindowExposure === true,
            leadSec: Number(leadMin) * 60,
            durationSec: Number(durationSec),
        };
    },

    // Pre-boost fill cadence cap. Enabled when the opt-in and autoBoost are on and onlyBoost is
    // off — matching nodeResolvers.ts and the rule engine's gate (onlyBoost
    // blocks every vote ahead of the pre-boost branch, so waking for it could
    // only no-op). Both boost windows go through as numbers;
    // thresholdWindow/leadWindows.ts computes the apply instant from live
    // boost state and re-guards the `0 = off` sentinel.
    resolveBoostPrefill: async (challengeId: string) => {
        const [voteBeforeBoost, autoBoost, onlyBoost, leadMin, boostTime, keyUnlockedBoostTime] = await Promise.all([
            host.getEffectiveSetting('voteBeforeBoost', challengeId),
            host.getEffectiveSetting('autoBoost', challengeId),
            host.getEffectiveSetting('onlyBoost', challengeId),
            host.getEffectiveSetting('voteBeforeBoostLeadMin', challengeId),
            host.getEffectiveSetting('boostTime', challengeId),
            host.getEffectiveSetting('keyUnlockedBoostTime', challengeId),
        ]);
        return {
            enabled: voteBeforeBoost === true && autoBoost === true && onlyBoost !== true,
            leadSec: Number(leadMin) * 60,
            boostTimeSec: Number(boostTime),
            keyUnlockedBoostTimeSec: Number(keyUnlockedBoostTime),
        };
    },

    // Currency-automation cadence cap: each ENABLED rule's timing, null when
    // off (the async-IPC twin of nodeResolvers.resolveCurrencyAuto).
    resolveCurrencyAuto: async (challengeId: string) => {
        const [key, swap, fill, manualPhotosOnly] = await Promise.all([
            currencyTimingOf(host, 'autoKeyUnlock', 'autoKey', challengeId),
            currencyTimingOf(host, 'autoSwap', 'autoSwap', challengeId),
            currencyTimingOf(host, 'autoExposureFill', 'autoExposureFill', challengeId),
            host.getEffectiveSetting('manualPhotosOnly', challengeId),
        ]);
        // Manual Only: no swap ever fires on its own, so there is no wake to hold for it.
        return { key, swap: manualPhotosOnly === true ? null : swap, fill };
    },

    // The account's boundaries come from the main process in one answer (it owns the ledgers, the caches and the clocks they are
    // read from); a host that has none collects none.
    resolveAccountWake: async () => (host.getAccountWake ? await host.getAccountWake() : null),

    resolveScenarioWake: async (challengeId: string) => {
        const status = await host.getScenarioStatus(challengeId);
        return status && !status.corrupt && status.timezone !== ''
            ? { scenario: status.scenario, state: status.state, timezone: status.timezone }
            : null;
    },
});

/** Fetch settings after list selection. Each decision owns its readers, even during overlapping rearms. */
export const loadCadenceReaders = async (
    host: Pick<AutovoteHost, 'getCadenceInputs' | 'getAccountWake' | 'logRendererWarning'>,
    challenges: Challenge[],
): Promise<CadenceReaders> => {
    const ids = [...new Set(challenges.map(({ id }) => String(id)))];
    const rowsById = new Map<string, CadenceRow>();
    let lastMinuteCheckMinutes: number | undefined;
    for (let offset = 0; offset < Math.max(ids.length, 1); offset += MAX_CADENCE_INPUT_IDS) {
        try {
            const batch = await host.getCadenceInputs(ids.slice(offset, offset + MAX_CADENCE_INPUT_IDS));
            if (!batch.success) throw new Error(batch.error);
            lastMinuteCheckMinutes ??= Number(batch.lastMinuteCheckMinutes);
            for (const row of batch.rows) rowsById.set(row.id, row);
        } catch (error) {
            // Warning delivery must not delay the timer.
            void host.logRendererWarning(`Could not read cadence inputs: ${errorMessage(error) ?? String(error)}`);
        }
    }

    return {
        ...createResolvers({
            getEffectiveSetting: (key, id) => rowsById.get(id)?.values[key],
            getScenarioStatus: (id) => rowsById.get(id)?.status ?? null,
            getAccountWake: host.getAccountWake,
        }),
        resolveLastMinuteCheckMinutes: () => lastMinuteCheckMinutes ?? 1,
    };
};
