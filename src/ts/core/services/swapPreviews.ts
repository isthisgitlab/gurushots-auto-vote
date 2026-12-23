// Swap previews awaiting confirmation, keyed `challengeId:imageId`. The commit
// must name the exact candidate the user was shown, which is either the app's
// ranked suggestion or a photo the user chose from the library. For a chosen
// photo this gate proves only that the commit names the id of a recent,
// single-use preview for that entry, which passed the live checks, the
// library-id format and "not already entered"; eligibility is the server's call
// when the swap is spent, as for the Pick… submit. An entry is single-use
// (deleted on any commit attempt) and expires after PREVIEW_TTL_MS; a later
// preview for the same entry replaces it. Bounded so a long session cannot grow
// it without limit.
const PREVIEW_TTL_MS = 5 * 60 * 1000;
const MAX_SWAP_PREVIEWS = 32;

export const previewKey = (challengeId: string | number, imageId: string | number) => `${challengeId}:${imageId}`;

export function createSwapPreviews() {
    const swapPreviews = new Map<string, { candidateId: string; expiresAt: number }>();
    const remember = (key: string, candidateId: string) => {
        const now = Date.now();
        for (const [k, v] of swapPreviews) {
            if (v.expiresAt <= now) swapPreviews.delete(k);
        }
        if (swapPreviews.size >= MAX_SWAP_PREVIEWS) {
            // Non-empty here (size >= MAX_SWAP_PREVIEWS), so the oldest key exists.
            swapPreviews.delete(swapPreviews.keys().next().value as string);
        }
        swapPreviews.set(key, { candidateId, expiresAt: now + PREVIEW_TTL_MS });
    };

    const take = (key: string): string | null => {
        const entry = swapPreviews.get(key);
        swapPreviews.delete(key);
        return entry && entry.expiresAt > Date.now() ? entry.candidateId : null;
    };

    return { remember, take };
}
