import { getApiStrategy } from '../apiFactory';
import { requireAuthToken } from '../services/auth';
import type { ApiStrategy } from '../apiFactory';
import type { SubjectProducers } from '../services/scenarioStatus';
import type { ScenarioIssue } from '../settings/scenarioSchema';

export type ScenarioReadStrategy = SubjectProducers & Pick<ApiStrategy, 'getBankroll'>;
export type AuthorizeScenarioReads = (
    label: string,
) =>
    | { ok: true; token: string; strategy: ScenarioReadStrategy }
    | { ok: false; response: { success: false; error: string; issues?: ScenarioIssue[] } };

export const authorizeScenarioReads: AuthorizeScenarioReads = (label) => {
    const guard = requireAuthToken(label);
    return guard.ok ? { ...guard, strategy: getApiStrategy() } : guard;
};
