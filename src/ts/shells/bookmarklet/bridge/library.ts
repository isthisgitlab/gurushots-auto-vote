import {
    answerFromCache,
    cleanSearch,
    hasWonChallenge,
    mapPhoto,
    MIN_WALK_INTERVAL_MS,
    validLibraryArgs,
} from '../../../core/ipc/actions/library';
import { createThrottle, SUPERSEDED } from '../../../core/ipc/actions/throttle';
import { dropContext, dropEpoch, writeListing } from '../../../core/services/libraryCache';
import { LIBRARY_ORDERS, orderByUploadDate } from '../../../core/librarySort';
import { CHOSEN_PHOTO_ID_RE, LIBRARY_BATCH_PHOTOS, MAX_WON_IDS } from '../../../core/settings/limits';
import { preparePageLibraryAction, readPageLibrary } from '../pageLibrary';
import { readPageOpenLibrary } from '../pageOpenLibrary';
import { readPageAccount } from '../pageAdapter';
import type { LibraryOrder } from '../../../core/librarySort';
import type { LibraryPhoto } from '../../../core/types/gurushots';
import type { LibraryUsage } from '../../../core/types/photoPicker';
import type { PageChallenge, SiteAngular } from '../pageAdapter';
import type { MutationLease } from '../run/dispatcher';

type Dependencies = {
    doc: Document;
    angular: SiteAngular;
    accountId: string;
    findChallenge(id?: string | number | null): PageChallenge | null;
    isReady?(): boolean;
};

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const photo = (value: unknown): value is LibraryPhoto => record(value) && typeof value.id === 'string';

export async function dispatchPageSubmission(
    deps: Dependencies,
    lease: MutationLease,
    id: string | number,
    photoIds: string[],
    options: {
        cancelled?: () => boolean;
        confirm?: (target: PageChallenge, count: number) => boolean;
        onUnclear?: () => void;
    } = {},
) {
    const target = deps.findChallenge(id);
    const execute =
        target &&
        preparePageLibraryAction(deps.doc, deps.angular, deps.accountId, target, {
            kind: 'submit',
            photoIds,
        });
    if (!target || !execute) return { ok: false, raw: null };
    const result = await lease.dispatch({
        ...(options.confirm
            ? {
                  source: 'manual' as const,
                  confirm: async () => options.confirm?.(target, photoIds.length) === true,
              }
            : { source: 'scheduled' as const }),
        action: 'submit-photos',
        target,
        irreversible: true,
        validate: async () => !options.cancelled?.() && deps.findChallenge(id)?.row === target.row,
        execute: async () => {
            try {
                const result = await execute();
                return result === 'refused' ? 'blocked' : result;
            } finally {
                dropContext(id);
            }
        },
    });
    if (result === 'uncertain' || result === 'unavailable') {
        options.onUnclear?.();
        return { ok: false, raw: null, unclear: true };
    }
    return { ok: result === 'confirmed', raw: { success: result === 'confirmed' } };
}

export async function submitPagePickedPhotos(
    deps: Dependencies,
    lease: MutationLease,
    confirm: (target: PageChallenge, count: number) => boolean,
    challengeId: string | number,
    imageIds: string[],
) {
    const { isPickedIds, submitPickedPhotos } = await import('../../../core/services/autoFill/manualFill');
    if (!isPickedIds(imageIds)) return { success: false as const, error: 'invalid-args' };
    const ids = [...imageIds];
    const target = deps.findChallenge(challengeId);
    if (!target || target.id !== String(challengeId)) return { success: false as const, error: 'not-available' };
    const execute = preparePageLibraryAction(deps.doc, deps.angular, deps.accountId, target, {
        kind: 'submit',
        photoIds: ids,
    });
    if (!execute) return { success: false as const, error: 'not-available' };
    const logger = await import('../../../core/logger');
    const attempt: { result?: Awaited<ReturnType<typeof submitPickedPhotos>> } = {};
    const outcome = await lease.dispatch({
        source: 'manual',
        action: 'submit-picked-photos',
        target,
        irreversible: true,
        confirm: async () => confirm(target, ids.length),
        validate: async () => deps.findChallenge(challengeId)?.row === target.row,
        execute: async () => {
            const current = deps.findChallenge(challengeId);
            if (current?.row !== target.row) return 'blocked';
            attempt.result = await submitPickedPhotos(current, '', ids, {
                logger,
                submitToChallenge: async () => {
                    try {
                        const result = await execute();
                        if (result === 'confirmed') return { ok: true, raw: { success: true } };
                        return { ok: false, raw: result === 'uncertain' ? null : { success: false } };
                    } finally {
                        dropContext(challengeId);
                    }
                },
            });
            if (attempt.result.success) return 'confirmed';
            return attempt.result.error === 'submit-unclear' ? 'uncertain' : 'blocked';
        },
    });
    if (outcome === 'uncertain') return { success: false as const, submitted: 0, error: 'submit-unclear' };
    return attempt.result ?? { success: false as const, error: 'not-available' };
}

export function createBookmarkletLibraryHandlers(deps: Dependencies) {
    const throttle = createThrottle(MIN_WALK_INTERVAL_MS);
    const ready = () => deps.isReady?.() ?? readPageAccount(deps.doc, deps.angular) === deps.accountId;
    return {
        'get-library-photos': async (
            _event: unknown,
            challengeId?: string | number | null,
            search?: string | null,
            mode?: 'cached' | 'fresh',
            usage?: LibraryUsage,
            start?: number | null,
            keep?: number | null,
            order?: LibraryOrder,
        ) => {
            if (!validLibraryArgs(challengeId, search, mode, usage, start, keep, order))
                return { success: false as const, error: 'invalid-args' };
            if (!ready()) return { success: false as const, error: 'library-read-failed' };
            const term = typeof search === 'string' ? cleanSearch(search) : undefined;
            const contextId = challengeId ?? null;
            const readUsage = usage ?? 'submit';
            const cacheable = term === undefined && (order === undefined || order === 'votes') && !start;
            if (mode === 'cached' && cacheable) {
                const cached = answerFromCache(contextId, readUsage);
                if (cached?.memberId === deps.accountId) return cached;
            }
            const epoch = dropEpoch();
            const answer = await throttle.run(async () => {
                const target = deps.findChallenge(challengeId);
                if (!target && challengeId == null) return { success: false as const, error: 'no-challenge-context' };
                const named = challengeId != null;
                const items = new Map<string, LibraryPhoto>();
                const skipped = new Set<string>();
                const limit = 100;
                let nextStart = start ?? 0;
                let counted = 0;
                let truncated = true;
                const readAtMs = Date.now();
                const sorting = LIBRARY_ORDERS[order ?? 'votes'];
                for (let page = 0; page < 20 && (page === 0 || Date.now() - readAtMs < 20000); page++) {
                    const query = {
                        c_id: target?.id ?? String(challengeId),
                        member_id: deps.accountId,
                        ...sorting,
                        start: nextStart,
                        limit,
                        search: term ?? null,
                        usage: readUsage,
                    };
                    const result = target
                        ? await readPageLibrary(deps.doc, deps.angular, deps.accountId, target, query)
                        : await readPageOpenLibrary(deps.doc, deps.angular, deps.accountId, query);
                    if (!ready()) return { success: false as const, error: 'library-read-failed' };
                    if (!record(result) || result.success !== true || !Array.isArray(result.items)) {
                        if (page === 0) return { success: false as const, error: 'library-read-failed' };
                        break;
                    }
                    for (const item of result.items) {
                        if (!photo(item) || !CHOSEN_PHOTO_ID_RE.test(item.id)) continue;
                        if (hasWonChallenge(item)) {
                            skipped.add(item.id);
                            continue;
                        }
                        if (items.has(item.id)) continue;
                        items.set(item.id, item);
                        if (!named || item.permission?.allowed === true) counted++;
                    }
                    nextStart += limit;
                    if (result.items.length < limit) {
                        truncated = false;
                        break;
                    }
                    if (counted >= (start != null ? (keep ?? LIBRARY_BATCH_PHOTOS) : 1000)) break;
                }
                const listing = {
                    photos: orderByUploadDate([...items.values()].map(mapPhoto), order ?? 'votes'),
                    memberId: deps.accountId,
                    wonCount: skipped.size,
                    wonIds: [...skipped].slice(0, MAX_WON_IDS),
                    truncated,
                    nextStart,
                    allowedKnown: named,
                    readAtMs,
                };
                if (cacheable && epoch === dropEpoch() && ready()) writeListing(contextId, listing, readUsage);
                return { success: true as const, ...listing, preview: false };
            });
            return answer === SUPERSEDED ? { success: false as const, error: 'superseded' } : answer;
        },
    };
}
