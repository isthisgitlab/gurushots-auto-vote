import { listPageChallenges, readPageAccount } from './pageAdapter';
import type { PageChallenge, SiteAngular } from './pageAdapter';
import type { PhotoActionOutcome } from './pagePhotoActions';

export interface PageLibraryQuery {
    c_id: string;
    member_id: string;
    order?: string;
    sort?: string;
    start: number;
    limit: number;
    search: string | null;
    usage: 'submit' | 'swap';
}

type SiteRecord = Record<string, unknown>;
const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;
const submitService = (
    value: unknown,
): value is {
    submitToChallenge(ids: string[], challengeId: string, type: string): Promise<unknown>;
} => record(value) && typeof value.submitToChallenge === 'function';
const swapService = (
    value: unknown,
): value is {
    swap(challengeId: string, oldPhotoId: string, newPhotoId: string): Promise<unknown>;
} => record(value) && typeof value.swap === 'function';
const libraryService = (value: unknown): value is { getPhotosPrivate(query: PageLibraryQuery): Promise<unknown> } =>
    record(value) && typeof value.getPhotosPrivate === 'function';

function current(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    target: PageChallenge,
    challenge: unknown,
): boolean {
    const row = listPageChallenges(doc, angular, accountId)?.find((item) => item.id === target.id);
    return (
        readPageAccount(doc, angular) === accountId &&
        row?.row === target.row &&
        row.controller === target.controller &&
        row.controller.challenge === challenge
    );
}

/** Read through the site's own library service. The caller validates the returned records. */
export async function readPageLibrary(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    target: PageChallenge,
    query: PageLibraryQuery,
): Promise<unknown | null> {
    const challenge = target.controller.challenge;
    try {
        if (
            query.c_id !== target.id ||
            query.member_id !== accountId ||
            !current(doc, angular, accountId, target, challenge)
        )
            return null;
        const service = angular.element(target.row).injector()?.get('PhotosManager');
        if (!libraryService(service)) return null;
        const response: unknown = await service.getPhotosPrivate(query);
        return current(doc, angular, accountId, target, challenge) ? response : null;
    } catch {
        return null;
    }
}

export type PageLibraryAction =
    | { kind: 'submit'; photoIds: string[] }
    | { kind: 'swap'; oldPhotoId: string; newPhotoId: string };

/** The caller owns selection, confirmation and durable pending state. */
export function preparePageLibraryAction(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    target: PageChallenge,
    action: PageLibraryAction,
): (() => Promise<PhotoActionOutcome>) | null {
    const challenge = target.controller.challenge;
    const ids = action.kind === 'submit' ? [...action.photoIds] : [action.oldPhotoId, action.newPhotoId];
    if (!accountId || !ids.length || ids.some((id) => !id) || new Set(ids).size !== ids.length) return null;
    try {
        if (!current(doc, angular, accountId, target, challenge)) return null;
    } catch {
        return null;
    }
    let dispatched = false;
    return async () => {
        if (dispatched) return 'blocked';
        let invoke: () => Promise<unknown>;
        try {
            if (!current(doc, angular, accountId, target, challenge)) return 'blocked';
            const service = angular.element(target.row).injector()?.get('challengeService');
            if (action.kind === 'submit') {
                if (!submitService(service)) return 'blocked';
                invoke = () => service.submitToChallenge(ids, target.id, target.type);
            } else {
                if (!swapService(service)) return 'blocked';
                invoke = () => service.swap(target.id, ids[0], ids[1]);
            }
            if (!current(doc, angular, accountId, target, challenge)) return 'blocked';
        } catch {
            return 'blocked';
        }
        dispatched = true;
        try {
            const result: unknown = await invoke();
            if (!current(doc, angular, accountId, target, challenge) || !record(result)) return 'uncertain';
            if (result.success === true) return 'confirmed';
            if (result.success === false) return 'refused';
            return 'uncertain';
        } catch {
            return 'uncertain';
        }
    };
}
