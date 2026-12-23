import { listPageChallenges, readPageAccount } from './pageAdapter';
import type { PageChallenge, SiteAngular } from './pageAdapter';
import type { PhotoActionOutcome } from './pagePhotoActions';

type SiteRecord = Record<string, unknown>;
const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;

type CurrencyService = {
    exposureAutofill(input: { el: string; el_id: string; challenge_ids: string[] }): Promise<unknown>;
    keyUnlock(challenge: SiteRecord, usage: string): Promise<unknown>;
};

/** The caller owns confirmation and durable pending state. */
export function preparePageCurrencyAction(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    target: PageChallenge,
    action: 'fill' | 'key',
): (() => Promise<PhotoActionOutcome>) | null {
    if (!accountId || !record(target.controller.challenge)) return null;
    const challenge = target.controller.challenge;
    const current = (): boolean => {
        const row = listPageChallenges(doc, angular, accountId)?.find((item) => item.id === target.id);
        return (
            readPageAccount(doc, angular) === accountId &&
            row?.row === target.row &&
            row.controller === target.controller &&
            row.controller.challenge === challenge
        );
    };
    if (!current()) return null;
    let dispatched = false;
    return async () => {
        if (dispatched) return 'blocked';
        let service: CurrencyService;
        try {
            if (!current()) return 'blocked';
            const candidate: unknown = angular.element(target.row).injector()?.get('challengeService');
            if (
                !record(candidate) ||
                typeof candidate.exposureAutofill !== 'function' ||
                typeof candidate.keyUnlock !== 'function' ||
                !current()
            )
                return 'blocked';
            service = candidate as CurrencyService;
        } catch {
            return 'blocked';
        }
        dispatched = true;
        try {
            const response: unknown =
                action === 'fill'
                    ? await service.exposureAutofill({
                          el: 'my_challenges',
                          el_id: accountId,
                          challenge_ids: [target.id],
                      })
                    : await service.keyUnlock(challenge, 'EXPOSURE_BOOST');
            if (!current() || !record(response)) return 'uncertain';
            if (response.success === true) return 'confirmed';
            if (response.success === false) return 'refused';
            return 'uncertain';
        } catch {
            return 'uncertain';
        }
    };
}
