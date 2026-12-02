import type { Bankroll, Challenge } from '../../../core/types/gurushots';
import { useState, useCallback, useEffect, useLayoutEffect } from 'react';
import { useTranslation } from '@/contexts/TranslationContext';
import { useChallenges } from '@/contexts/ChallengesContext';
import { useTimers } from '@/hooks/useTimers';
import { ChallengeCard } from './ChallengeCard';
import { BoostWindowBanner } from './BoostWindowBanner';
import { LowExposureBanner } from './LowExposureBanner';
import { ChallengeNav } from './ChallengeNav';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { IconActionButton } from '@/components/ui/IconActionButton';
import { InlineError } from '@/components/ui/InlineError';
import { ResetIcon } from '@/components/ui/ResetButton';
import { StrokeIcon, ICON_PATHS } from '@/components/ui/StrokeIcon';
import { LocalOnlyHint } from '@/components/ui/LocalOnlyHint';
import { usePlatformCapabilities } from '@/api/usePlatformCapabilities';
import * as ipc from '@/api/ipc';
import { ChallengesRefusedError } from '@/api/useActiveChallenges';

/** The host's effective card density (useEffectiveSettings): a running scenario's, or the saved one; null where unknown. */
export type EffectiveDensity = { compactCards: boolean | null; compactCardActions: boolean | null; revision: number };

/**
 * Global card density: the compactCards default and the compactCardActions
 * switch, kept in sync with settings-changed events, plus `refreshKey` — bumped
 * whenever a setting changes and handed to each ChallengeCard as
 * `settingsVersion`, so the card re-reads its effective settings and its
 * deadline-action preview in place (no remount).
 *
 * What the cards show is the effective density once the host has published one (its revision also bumps `refreshKey`, so
 * every card reads its own effective value again); the toggle below still writes the saved default and nothing else.
 */
function useGlobalCardDensity(onError: (message: string | null) => void, effective: EffectiveDensity | null) {
    const { t } = useTranslation();
    const [savedCompact, setGlobalCompact] = useState(false);
    const [savedActions, setCompactActions] = useState(false);
    const [refreshKey, setRefreshKey] = useState(0);
    const globalCompact = effective?.compactCards ?? savedCompact;
    const compactActions = effective?.compactCardActions ?? savedActions;
    const effectiveRevision = effective?.revision ?? null;
    useEffect(() => {
        if (effectiveRevision !== null) setRefreshKey((k) => k + 1);
    }, [effectiveRevision]);

    // Read the global compactCards default and the compactCardActions switch
    // + listen for settings-changed events so the toggle below stays in sync
    // if it gets flipped elsewhere (e.g. via the Settings modal).
    useLayoutEffect(() => {
        const sync = async () => {
            try {
                const [compact, actions] = await Promise.all([
                    ipc.getGlobalDefault('compactCards'),
                    ipc.getGlobalDefault('compactCardActions'),
                ]);
                setGlobalCompact(compact === true);
                setCompactActions(actions === true);
            } catch {
                /* default to false (detailed cards, action-free compact tiles) */
            }
        };
        void sync();
        const off = ipc.onSettingsChanged(() => {
            void sync();
            // Bump refreshKey so each ChallengeCard re-reads its effective
            // settings (any per-challenge override + the new global default)
            // in place — cards are not remounted, so an in-flight action
            // keeps its busy state.
            setRefreshKey((k) => k + 1);
        });
        return () => {
            if (typeof off === 'function') off();
        };
    }, []);

    const toggleGlobalCompact = useCallback(async () => {
        const next = !globalCompact;
        onError(null);
        try {
            // A refused write answers false rather than throwing: the layout stays as it was.
            if ((await ipc.setGlobalDefault('compactCards', next)) === false) {
                onError(t('errors.compactToggleFailed'));
                return;
            }
            setGlobalCompact(next);
            setRefreshKey((k) => k + 1);
        } catch {
            // Leave the layout as it was, and say so.
            onError(t('errors.compactToggleFailed'));
        }
    }, [globalCompact, onError, t]);

    return { globalCompact, compactActions, refreshKey, toggleGlobalCompact };
}

/**
 * Challenges section with Vote All, Refresh buttons, and challenge cards.
 * `autovoteCycles` plus the count of manual passes started here make each
 * card's `passVersion`: a finished pass can move a scenario on without
 * changing the challenge payload, so the card re-reads its scenario status
 * on this signal rather than waiting for the data to differ.
 *
 * @param props.onBankrollChanged - called after a spend changed the balance
 */
export function ChallengesSection({
    timezone,
    autovoteRunning,
    autovoteCycles = 0,
    isLoggedIn,
    onChallengeSettingsClick,
    bankroll = null,
    onBankrollChanged,
    effectiveDensity = null,
}: {
    timezone: string;
    autovoteRunning: boolean;
    autovoteCycles?: number;
    isLoggedIn: boolean;
    onChallengeSettingsClick: (challengeId: Challenge['id'], challengeTitle: string) => void;
    bankroll?: Bankroll | null;
    onBankrollChanged?: () => void | Promise<void>;
    /** what the host publishes for the card density now; null: show the saved default */
    effectiveDensity?: EffectiveDensity | null;
}) {
    const { t } = useTranslation();
    const { viewPrefsLocal } = usePlatformCapabilities();
    const { challenges, loading, error, refetch } = useChallenges();
    const times = useTimers(challenges);
    // The message of the last failed Vote all / Run / layout toggle, shown below their row.
    const [actionError, setActionError] = useState<string | null>(null);
    const { globalCompact, compactActions, refreshKey, toggleGlobalCompact } = useGlobalCardDensity(
        setActionError,
        effectiveDensity,
    );

    // Shared success path for the Vote All / Run buttons below (awaited, so
    // their spinner holds until the refreshed list lands).
    const [manualPasses, setManualPasses] = useState(0);
    const refetchAfterAction = useCallback(() => {
        setManualPasses((n) => n + 1);
        return refetch(true);
    }, [refetch]);

    // Per-card success path: refresh without holding the card's spinner.
    const handleVoteComplete = useCallback(() => {
        setManualPasses((n) => n + 1);
        void refetch(true);
    }, [refetch]);

    const handleRefresh = useCallback(() => {
        void refetch();
    }, [refetch]);

    // A key / swap / fill spend changes both the challenge and the balance.
    const handleCurrencySpent = useCallback(() => {
        handleVoteComplete();
        if (onBankrollChanged) void onBankrollChanged();
    }, [handleVoteComplete, onBankrollChanged]);

    // Transient-failure banner: a failed fetch (retries exhausted) surfaces
    // here instead of being silently shown as "no challenges". Auto-clears on
    // the next successful refresh. A refusal carries the key of its text, translated here so it follows a
    // language change; every other error reads as a failed fetch.
    const fetchErrorBanner = error ? (
        <div role="alert" className="alert alert-warning text-sm mb-4">
            <span>{error instanceof ChallengesRefusedError ? t(error.key) : t('errors.fetchFailed')}</span>
        </div>
    ) : null;

    if (loading && challenges.length === 0) {
        return (
            <div className="flex justify-center py-8">
                <LoadingSpinner size="lg" />
            </div>
        );
    }

    if (challenges.length === 0) {
        return (
            <div>
                {fetchErrorBanner}
                {!(error instanceof ChallengesRefusedError) && (!isLoggedIn || !error) && (
                    <div className="text-center py-4 text-base-content/70">
                        {isLoggedIn ? t('app.noActiveChallenges') : t('app.pleaseLogin')}
                    </div>
                )}
                {error && isLoggedIn && (
                    <div className="text-center">
                        <button
                            type="button"
                            className="btn btn-outline btn-sm max-sm:min-h-10"
                            onClick={handleRefresh}
                        >
                            {t('common.refresh')}
                        </button>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div>
            {fetchErrorBanner}
            {/* Action Buttons — flex-wrap so the Compact toggle wraps
                to a second row on narrow viewports instead of clipping
                off the right edge. */}
            <div className="flex flex-wrap gap-2 mb-4 items-center">
                {!autovoteRunning && (
                    <>
                        <IconActionButton
                            className="btn btn-neutral btn-sm max-sm:min-h-10"
                            action={() => ipc.voteAllChallengesManual()}
                            onSuccess={refetchAfterAction}
                            onError={setActionError}
                            failureLogPrefix="Vote All failed"
                            errorLogPrefix="Error during Vote All"
                            loadingLabel={t('app.votingAll')}
                            icon={ICON_PATHS.vote}
                            label={t('app.voteAll')}
                        />
                        <IconActionButton
                            className="btn btn-neutral btn-sm max-sm:min-h-10"
                            action={() => ipc.runVotingCycle()}
                            title={t('app.runHint')}
                            onSuccess={refetchAfterAction}
                            onError={setActionError}
                            failureLogPrefix="Run failed"
                            errorLogPrefix="Error during Run"
                            loadingLabel={t('app.running')}
                            icon={ICON_PATHS.run}
                            label={t('app.run')}
                        />
                        <button
                            className="btn btn-outline btn-sm max-sm:min-h-10"
                            onClick={handleRefresh}
                            disabled={loading}
                        >
                            {loading ? <LoadingSpinner size="xs" decorative /> : <ResetIcon />}
                            {t('app.refresh')}
                        </button>
                    </>
                )}
                {/* Global compact-mode toggle. Sets the default density
                    for all cards; per-card overrides on individual
                    challenges remain.

                    The label names the ACTION, not the current state — this is
                    a button, so while the cards are compact it reads "Details"
                    ("click to get details"), matching the per-card toggle in
                    ChallengeCard. The icon follows the same rule: it depicts
                    the view you are about to switch TO. */}
                <button
                    className="btn btn-outline btn-sm sm:ml-auto max-sm:min-h-10"
                    onClick={() => void toggleGlobalCompact()}
                    aria-describedby={viewPrefsLocal ? 'challenges-compact-device-hint' : undefined}
                >
                    <StrokeIcon
                        d={globalCompact ? ICON_PATHS.listCompact : ICON_PATHS.listDetailed}
                        className="w-4 h-4 mr-1"
                    />
                    {globalCompact ? t('app.details') : t('app.compact')}
                </button>
                {/* The dense toolbar row takes no extra line: the remote page's hint is visually
                    hidden, and the button points at it for assistive tech. It stays a sibling of
                    the button — inside it the text would join the accessible name and then be
                    announced a second time through aria-describedby. */}
                {viewPrefsLocal && <LocalOnlyHint id="challenges-compact-device-hint" srOnly />}
            </div>
            {!autovoteRunning && <p className="-mt-2 mb-4 text-sm text-base-content/70">{t('app.runHint')}</p>}
            {actionError && (
                <InlineError className="-mt-2 mb-4" onDismiss={() => setActionError(null)}>
                    {actionError}
                </InlineError>
            )}

            {/* Boost-window summary: anchors to the challenges whose boost
                window is open right now. Self-hides when none are open. */}
            <BoostWindowBanner challenges={challenges} />

            {/* Low-exposure summary: anchors to running challenges whose
                exposure is at or near zero. Self-hides when none are low. */}
            <LowExposureBanner challenges={challenges} />

            {/* Jump-to-challenge index: anchors to every card by title so the
                user can click a name instead of scrolling. */}
            <ChallengeNav challenges={challenges} />

            {/* Challenge Cards — a grid where each card picks its own span:
                a detailed card is col-span-full, compact tiles share a row,
                as many per row as fit at >= 16rem each. */}
            <div
                id="challenges-container"
                className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-3"
            >
                {challenges.map((challenge) => (
                    <ChallengeCard
                        key={challenge.id}
                        settingsVersion={refreshKey}
                        passVersion={autovoteCycles + manualPasses}
                        challenge={challenge}
                        defaultCompact={globalCompact}
                        compactActions={compactActions}
                        timeRemaining={times[challenge.id]}
                        timezone={timezone}
                        autovoteRunning={autovoteRunning}
                        onVoteComplete={handleVoteComplete}
                        onSettingsClick={onChallengeSettingsClick}
                        bankroll={bankroll}
                        onCurrencySpent={handleCurrencySpent}
                    />
                ))}
            </div>
        </div>
    );
}
