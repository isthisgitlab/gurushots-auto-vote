/**
 * IPC handlers for read-only, main-side computations the renderer can't run
 * itself because they need the settings facade (services/VotingLogic is
 * renderer-unreachable — it transitively imports node:fs/electron).
 *
 * get-deadline-actions powers the per-card deadline
 * timeline + boost/turbo conflict signal. It takes the challenge object the
 * renderer already holds (from useActiveChallenges) — NOT a challengeId to
 * re-fetch — so one settings change doesn't fan out N full-list network calls.
 * It is strictly read-only: it never calls an apply/mutation path, so it
 * cannot perturb a concurrent voting pass.
 *
 * Registered through registerHandlers() in the Electron shell (like every other module) so it
 * inherits the isTrustedSender frame-origin guard; a hand-rolled
 * ipcMain.handle would bypass it while still passing manifest name-parity.
 */

import * as logger from '../logger';
import * as settings from '../settings';
import * as votingLogic from '../services/VotingLogic';
import { SCENARIO_UNAVAILABLE_ERROR } from './actions/shared';
import { getEntryAgeLedger } from '../apiFactory';
import { refreshScenarioStateAsync } from '../scenarioStateStore';
import { MAX_CADENCE_INPUT_IDS } from '../scheduling/cadenceInputs';
import { invalidArgs, isIdArg } from './isIdArg';

import type { IpcHandlerMap } from './invokeHandler';
import type { Challenge } from '../types/gurushots';

const buildHandlers = () =>
    ({
        'get-cadence-inputs': async (_event: unknown, challengeIds: Array<string | number>) => {
            if (
                !Array.isArray(challengeIds) ||
                challengeIds.length > MAX_CADENCE_INPUT_IDS ||
                !Array.from(challengeIds).every(isIdArg)
            ) {
                return invalidArgs;
            }
            try {
                // The Android background service can publish a phase while the window is open.
                await refreshScenarioStateAsync();
                return { success: true as const, ...settings.captureCadenceInputs(challengeIds) };
            } catch (error) {
                logger.withCategory('voting').error('Error reading cadence inputs:', error);
                return { success: false as const, error: 'cadence-inputs-unavailable' };
            }
        },
        'get-deadline-actions': async (event: unknown, challenge: Challenge) => {
            try {
                if (!challenge || typeof challenge !== 'object' || Array.isArray(challenge)) {
                    return { success: false as const, error: 'invalid challenge' };
                }
                // Defense-in-depth on the renderer-supplied id (used downstream as a
                // per-challenge override lookup key): only a string/number is a valid
                // challenge id. Rejects e.g. an object/array id before it reaches the
                // settings facade.
                const idType = typeof challenge.id;
                if (idType !== 'string' && idType !== 'number') {
                    return { success: false as const, error: 'invalid challenge id' };
                }
                // Its timings come from the challenge's own settings: none while its scenario settings are unavailable.
                if (settings.scenarioSubjectAvailable(challenge.id) === false) {
                    return { success: false as const, error: SCENARIO_UNAVAILABLE_ERROR };
                }
                const now = Math.floor(Date.now() / 1000);
                const {
                    actions,
                    boostBlocked,
                    turboBlocked,
                    boostBlockedBy,
                    turboBlockedBy,
                    boostReleaseAt,
                    turboReleaseAt,
                    boostPinSubmits,
                } = votingLogic.describeDeadlineActions(challenge, now, getEntryAgeLedger());
                return {
                    success: true as const,
                    actions,
                    boostBlocked,
                    turboBlocked,
                    boostBlockedBy,
                    turboBlockedBy,
                    boostReleaseAt,
                    turboReleaseAt,
                    boostPinSubmits,
                };
            } catch (error) {
                logger.withCategory('voting').error('Error computing deadline actions:', error);
                return { success: false as const, error: 'Failed to compute deadline actions' };
            }
        },
    }) satisfies IpcHandlerMap;

export { buildHandlers };
