import { listPageChallenges, readPageAccount } from './pageAdapter';
import type { PageChallenge, SiteAngular } from './pageAdapter';

type SiteRecord = Record<string, unknown>;
type PhotoAction = 'boost' | 'turbo';
export type PhotoActionOutcome = 'confirmed' | 'refused' | 'blocked' | 'uncertain';

const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;
const boostService = (
    value: unknown,
): value is { boostPhoto(photo: SiteRecord, challenge: SiteRecord): Promise<unknown> } =>
    record(value) && typeof value.boostPhoto === 'function';
const turboService = (
    value: unknown,
): value is { setChallengeTurbo(challengeId: string, photoId: string): Promise<unknown> } =>
    record(value) && typeof value.setChallengeTurbo === 'function';

/** Prepare a single site action. The caller owns confirmation and durable pending state. */
export function preparePagePhotoAction(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    target: PageChallenge,
    photoId: string,
    action: PhotoAction,
): (() => Promise<PhotoActionOutcome>) | null {
    if (!accountId || !photoId || !record(target.controller.challenge)) return null;
    const challenge = target.controller.challenge;
    if (!record(challenge.member) || !record(challenge.member.ranking)) return null;
    const entries = challenge.member.ranking.entries;
    if (!Array.isArray(entries)) return null;
    const matches = entries.filter((entry: unknown) => record(entry) && entry.id === photoId);
    if (matches.length !== 1 || !record(matches[0])) return null;
    const photo = matches[0];

    const current = (): boolean => {
        const rows = listPageChallenges(doc, angular, accountId);
        const row = rows?.find((item) => item.id === target.id);
        return (
            readPageAccount(doc, angular) === accountId &&
            row?.row === target.row &&
            row.controller === target.controller &&
            row.controller.challenge === challenge &&
            record(challenge.member) &&
            record(challenge.member.ranking) &&
            challenge.member.ranking.entries === entries &&
            entries.filter((entry: unknown) => record(entry) && entry.id === photoId).length === 1 &&
            entries.includes(photo) &&
            photo.id === photoId
        );
    };
    if (!current()) return null;
    let dispatched = false;
    return async () => {
        if (dispatched) return 'blocked';
        let invoke: () => Promise<unknown>;
        try {
            if (!current()) return 'blocked';
            const service = angular
                .element(target.row)
                .injector()
                ?.get(action === 'boost' ? 'challengeService' : 'NgChallengesService');
            if (action === 'boost') {
                if (!boostService(service)) return 'blocked';
                invoke = () => service.boostPhoto(photo, challenge);
            } else {
                if (!turboService(service)) return 'blocked';
                invoke = () => service.setChallengeTurbo(target.id, photoId);
            }
            if (!current()) return 'blocked';
        } catch {
            return 'blocked';
        }
        dispatched = true;
        try {
            const response: unknown = await invoke();
            if (!current() || !record(response)) return 'uncertain';
            if (response.success === true) return 'confirmed';
            if (response.success === false) return 'refused';
            return 'uncertain';
        } catch {
            return 'uncertain';
        }
    };
}
