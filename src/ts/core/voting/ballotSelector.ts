import type { VoteImage } from '../types/gurushots';

// A non-finite value or one below 1 means no cap.
const voteCapOf = (maxVotes: number | undefined): number =>
    typeof maxVotes === 'number' && Number.isFinite(maxVotes) && maxVotes >= 1 ? Math.floor(maxVotes) : Infinity;

const selectBallot = (
    images: VoteImage[],
    exposure_factor: number,
    targetExposure: number = 100,
    maxVotes?: number,
) => {
    // Vote over a shuffled, de-duplicated copy of the pool.
    //
    // Iterating a shuffled deduped list makes termination structural: each iteration
    // consumes exactly one candidate. Random sampling with a `seen.size === images.length`
    // stop is unreachable whenever the endpoint returns one image id twice — the Set can
    // never grow to the array's length — so it would spin forever on `continue`,
    // synchronously, with no cancellation check. Shuffling first gives the same
    // distribution over selection order that random sampling would.
    const uniqueImages = [];
    const seenImageIds = new Set();
    for (const image of images) {
        if (!image || seenImageIds.has(image.id)) continue;
        seenImageIds.add(image.id);
        uniqueImages.push(image);
    }

    // Fisher-Yates, so the pick order stays unbiased.
    for (let i = uniqueImages.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [uniqueImages[i], uniqueImages[j]] = [uniqueImages[j], uniqueImages[i]];
    }

    const votedImageIds = [];
    let unusableRatios = 0;
    const voteCap = voteCapOf(maxVotes);
    let capped = false;

    for (const image of uniqueImages) {
        // Keep this comparison as written rather than negating it. A caller can pass a
        // function as the target, and `number < function` is false — but so is
        // `number >= function`, so an inverted test would vote the whole pool instead of
        // standing down. See the thresholdFunction case in tests/api/voting.test.ts.
        if (!(exposure_factor < targetExposure)) break;
        if (votedImageIds.length >= voteCap) {
            capped = true;
            break;
        }

        votedImageIds.push(image.id);

        // A missing or non-numeric ratio must not poison the accumulator: `NaN < target` is
        // false, so a single malformed entry would end the loop after one vote and submit
        // a near-empty ballot without warning. Count it instead and keep going.
        const ratio = Number(image.ratio);
        if (Number.isFinite(ratio)) {
            exposure_factor += ratio;
        } else {
            unusableRatios++;
        }
    }

    return { votedImageIds, exposure_factor, unusableRatios, uniqueCount: uniqueImages.length, capped };
};

export { selectBallot };
