import { listPageChallenges, pageVerificationOrObstruction, readPageAccount, submitPageBallot } from '../pageAdapter';
import { createRunController } from './controller';
import { standaloneThreshold } from './cadence';
import { createStandaloneControls } from './controls';
import { createPagePass } from './page';
import { runSharedPass } from './pass';
import { installBookmarkletPlatform } from './platform';
import { createPendingStorage } from './pending';
import type { PageBallot, SiteAngular } from '../pageAdapter';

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

type VotingSetting =
    | 'exposure'
    | 'exposureTarget'
    | 'finalWindowExposure'
    | 'finalWindowExposureTarget'
    | 'useFinalWindowExposure'
    | 'finalWindowDuration'
    | 'lastMinuteThreshold'
    | 'voteOnlyInLastMinute'
    | 'voteBeforeFinalWindow'
    | 'voteBeforeFinalWindowLeadMin';

async function buildStandaloneRuntime({ win, doc, angular }: { win: Window; doc: Document; angular: SiteAngular }) {
    const account = readPageAccount(doc, angular);
    if (!account || !win.crypto?.subtle || !win.navigator.locks) return null;
    const challenges = listPageChallenges(doc, angular, account);
    if (!challenges) return null;
    const digest = async (value: string): Promise<string> => {
        const bytes = await win.crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
        return win
            .btoa(String.fromCharCode(...new Uint8Array(bytes)))
            .replaceAll('+', '-')
            .replaceAll('/', '_')
            .replaceAll('=', '');
    };
    const accountScope = await digest(`account:${account}`);
    const scopes = new Map<string, string>();
    for (const challenge of challenges) scopes.set(challenge.id, await digest(`challenge:${account}:${challenge.id}`));
    if (readPageAccount(doc, angular) !== account) return null;
    try {
        installBookmarkletPlatform(win.localStorage, { account: accountScope, challenges: scopes });
    } catch {
        return null;
    }
    const settings = require('../../../core/settings') as typeof import('../../../core/settings');
    const loaded = settings.loadSettings();
    if (settings.getSettingsRecovery()?.blocking) return null;
    const unique = <T>(values: T[]): T[] => [...new Set(values)];
    const ids = challenges.length ? challenges.map((challenge) => challenge.id) : [null];
    const limits = (): ActiveLimits => ({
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
    });
    const controller = createRunController<PageBallot | null>({
        pending: createPendingStorage(win.localStorage, accountScope),
        locks: win.navigator.locks,
        lockScope: async (id) => {
            if (id !== account) throw new Error('Account changed');
            return accountScope;
        },
        adapter: {
            read: async () => {
                const id = readPageAccount(doc, angular);
                return id ? { accountId: id, snapshot: null } : null;
            },
            watchAccountChange: (stop) => {
                const timer = win.setInterval(() => {
                    if (readPageAccount(doc, angular) !== account) stop();
                }, 500);
                return () => win.clearInterval(timer);
            },
            submit: async (ballot, idsToVote, signal) =>
                ballot
                    ? submitPageBallot(
                          doc,
                          angular,
                          ballot,
                          idsToVote,
                          () => pageVerificationOrObstruction(doc, ballot.modal),
                          signal,
                      )
                    : 'blocked',
        },
        run: async (_account, signal, submit) => {
            const { computeNextCycleDelayMs } =
                require('../../../core/scheduling/thresholdWindow') as typeof import('../../../core/scheduling/thresholdWindow');
            const { getRandomCheckFrequencyMs, MIN_CYCLE_GAP_MS } =
                require('../../../core/scheduling/randomDelay') as typeof import('../../../core/scheduling/randomDelay');
            while (!signal.aborted) {
                const page = createPagePass(doc, angular, account, signal);
                const list = page.challenges;
                page.challenges = async () => {
                    const current = await list();
                    if (
                        current.fetchFailed ||
                        current.challenges.length !== scopes.size ||
                        current.challenges.some((challenge) => !scopes.has(String(challenge.id)))
                    ) {
                        return { challenges: [], fetchFailed: true };
                    }
                    return current;
                };
                const result = await runSharedPass(page, signal, submit);
                if (result || signal.aborted) return result;
                const current = await page.challenges();
                if (current.fetchFailed) return 'unavailable';
                const now = Math.floor(Date.now() / 1000);
                const byId = new Map(current.challenges.map((challenge) => [String(challenge.id), challenge]));
                const cadence = await computeNextCycleDelayMs(current.challenges, now, {
                    normalDelayMs: getRandomCheckFrequencyMs(loaded.app),
                    lastMinuteCheckMinutes: 1,
                    minGapMs: MIN_CYCLE_GAP_MS,
                    resolveThreshold: (id) =>
                        standaloneThreshold(
                            byId.get(id),
                            now,
                            settings.getEffectiveSetting('lastMinuteThreshold', id),
                            settings.getEffectiveSetting('useFinalWindowExposure', id),
                            settings.getEffectiveSetting('finalWindowDuration', id),
                        ),
                    resolveFinalWindowTopUp: (id) => ({
                        enabled:
                            settings.getEffectiveSetting('useFinalWindowExposure', id) &&
                            settings.getEffectiveSetting('voteBeforeFinalWindow', id),
                        leadSec: settings.getEffectiveSetting('voteBeforeFinalWindowLeadMin', id) * 60,
                        durationSec: settings.getEffectiveSetting('finalWindowDuration', id),
                    }),
                });
                await new Promise<void>((resolve) => {
                    const timer = win.setTimeout(() => {
                        signal.removeEventListener('abort', stop);
                        resolve();
                    }, cadence.delayMs);
                    const stop = () => {
                        win.clearTimeout(timer);
                        resolve();
                    };
                    signal.addEventListener('abort', stop, { once: true });
                    if (signal.aborted) stop();
                });
            }
        },
    });
    const setSetting = (key: VotingSetting, value: number | boolean | null, challengeId?: string): boolean => {
        if (
            controller.status() === 'starting' ||
            controller.status() === 'running' ||
            controller.status() === 'stopping'
        )
            return false;
        if (readPageAccount(doc, angular) !== account || (challengeId !== undefined && !scopes.has(challengeId)))
            return false;
        return challengeId === undefined
            ? settings.setGlobalDefault(key, value)
            : settings.setChallengeOverride(key, challengeId, value);
    };
    return {
        controller,
        limits,
        setSetting,
        settings: () => ({
            exposure: settings.getGlobalDefault('exposure'),
            exposureTarget: settings.getGlobalDefault('exposureTarget'),
        }),
        controls: (format: (limits: ActiveLimits) => string) =>
            createStandaloneControls(controller, () => format(limits())),
    };
}

const instance = Symbol.for('gurushots.bookmarklet.runtime');
type RuntimePromise = ReturnType<typeof buildStandaloneRuntime>;
type RuntimeWindow = Window & { [instance]?: RuntimePromise };

export function createStandaloneRuntime(options: { win: Window; doc: Document; angular: SiteAngular }): RuntimePromise {
    const host = options.win as RuntimeWindow;
    const previous = host[instance];
    if (previous)
        return previous.then((runtime) => {
            runtime?.controller.stop();
            return runtime;
        });
    const pending = buildStandaloneRuntime(options);
    host[instance] = pending;
    pending
        .then((runtime) => {
            if (!runtime) {
                delete host[instance];
                return;
            }
            runtime.controller.subscribe((status) => {
                if (status === 'disposed') delete host[instance];
            });
        })
        .catch(() => {
            delete host[instance];
        });
    return pending;
}
