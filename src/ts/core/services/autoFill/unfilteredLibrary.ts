/**
 * Auto-fill — the unfiltered-library read: the vote-ordered walk, then the
 * API's default order when that holds nothing eligible.
 */

import type { PickerPhoto } from '../../types/photoPicker';
import type { RankDeps } from '../../types/autoFill';

/**
 * Whether a candidate list holds a photo the challenge allows. `excludeIds`
 * names the photos the challenge's swap history took out; a list holding only
 * those counts as empty, so the caller falls back rather than returning photos
 * the fill would filter away anyway.
 */
const isEligible = (p: PickerPhoto, excludeIds?: Set<string> | null) =>
    Boolean(p && p.permission && p.permission.allowed === true && p.id && !excludeIds?.has(String(p.id)));

const hasEligible = (list: PickerPhoto[], excludeIds?: Set<string> | null) =>
    list.some((p) => isEligible(p, excludeIds));

const mergePhotoSnapshots = (first: PickerPhoto, next: PickerPhoto): PickerPhoto => {
    const firstAllowed = first.permission?.allowed;
    const nextAllowed = next.permission?.allowed;
    if (firstAllowed === false) return first;
    if (nextAllowed === false || (firstAllowed !== true && nextAllowed === true)) return next;
    if (firstAllowed !== true || nextAllowed !== true) return first;
    if (!Array.isArray(next.labels) || next.labels.length === 0) return first;
    const firstLabels = Array.isArray(first.labels) ? first.labels : [];
    return { ...first, labels: [...new Set([...firstLabels, ...next.labels])] };
};

/** Keep the first position. An explicit denial wins a conflict. Preserve labels from allowed snapshots. */
const dedupById = (photos: PickerPhoto[]): PickerPhoto[] => {
    const byId = new Map<string, PickerPhoto>();
    for (const photo of photos) {
        const previous = byId.get(photo.id);
        byId.set(photo.id, previous ? mergePhotoSnapshots(previous, photo) : photo);
    }
    return [...byId.values()];
};

/**
 * The unfiltered library read: the vote-ordered walk, then the API's default order when that holds nothing
 * eligible. `excludeIds` (photos the swap history took out) makes a page count as empty when it holds only
 * those. A caller that started `trace.readFailed` at false is told when both reads failed on their first page.
 */
const readUnfilteredLibrary = async (
    challengeId: string | number,
    token: string,
    getEligiblePhotos: RankDeps['getEligiblePhotos'],
    {
        logLabel,
        usageOpt,
        trace,
        excludeIds,
        completenessTrace,
    }: {
        logLabel: string;
        usageOpt: { usage?: string };
        trace?: { walkedUnfiltered: boolean; readFailed?: boolean; truncated?: boolean };
        excludeIds?: Set<string> | null;
        completenessTrace?: { walkedUnfiltered: boolean };
    },
): Promise<PickerPhoto[]> => {
    const asked = completenessTrace || trace?.readFailed !== undefined || trace?.truncated !== undefined;
    const readStateOf = (): { firstPageFailed: boolean; truncated?: boolean } =>
        trace?.truncated === undefined && !completenessTrace
            ? { firstPageFailed: false }
            : { firstPageFailed: false, truncated: false };
    const byVotesRead = readStateOf();
    const defaultRead = readStateOf();
    const tracked = (readState: typeof byVotesRead) => (asked ? { readState } : {});
    const byVotes = await getEligiblePhotos(challengeId, token, {
        paginate: true,
        logLabel,
        ...tracked(byVotesRead),
        ...usageOpt,
    });
    // Either way out, the walk that was just read may have stopped early.
    const noteTruncated = () => {
        if (completenessTrace && (byVotesRead.firstPageFailed || byVotesRead.truncated))
            completenessTrace.walkedUnfiltered = false;
        if (trace?.truncated !== undefined && (byVotesRead.truncated === true || defaultRead.truncated === true)) {
            trace.truncated = true;
        }
    };
    if (hasEligible(byVotes, excludeIds)) {
        noteTruncated();
        return byVotes;
    }
    const byDefault = await getEligiblePhotos(challengeId, token, {
        order: 'default',
        logLabel,
        ...tracked(defaultRead),
        ...usageOpt,
    });
    if (trace && byVotesRead.firstPageFailed && defaultRead.firstPageFailed) trace.readFailed = true;
    noteTruncated();
    // Merge, don't discard — symmetric with the themed merge in candidates.ts:
    // the default-order page leads, the vote-ordered page trails, deduped by
    // id. The trailing photos may be swap-history removals the caller's filter
    // re-allows for chosen ids, or photos the server disallowed (which every
    // consumer's allowed filter drops), and a byDefault read that failed
    // (empty) must not lose them either.
    return dedupById([...byDefault, ...byVotes]);
};

export { isEligible, hasEligible, dedupById, readUnfilteredLibrary };
