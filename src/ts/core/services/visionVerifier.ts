/**
 * Local image/text check for the highest-ranked fill candidates of ANY
 * challenge. Prompts use the title subject and opening description, except for
 * the shared eye-contact interpretation. The model is
 * downloaded and checksummed by the build, then shipped with the application.
 *
 * The check normally reorders candidates. On a scored abstention it can return
 * no photo when the caller requests it. Photos the model finds
 * clearly off-theme move behind the ones it accepts (the rejected ones in
 * order of fit). Among the accepted photos the tag ranking, the model's fit and
 * the photos' votes are weighed together (photoPicker/jointRank.ts) inside each
 * gate group: matched photos stay ahead of unmatched ones and a photo matching
 * more Should Include Tags stays ahead of one matching fewer. Votes come from
 * the caller's `loadVotes` and only for the accepted photos; a failed lookup
 * counts them all as unknown. A challenge with no visual subject ("Guru of The
 * Week", "It's all About Balance"), a failed image fetch, or a failed
 * inference leaves the tag order untouched, and no votes are looked up.
 */
import { platform } from '../platform/port';
import { entryPhotoUrl } from '../format/photoUrl';
import { oneLine } from '../format/logSafe';
import { OFF_THEME_MARGIN, jointOrder, readChallengeTheme, stripTags, visualSubjectWords } from './photoPicker';
import * as lexicon from './semantic/lexicon';

import type { JointBreakdown, JointInput, VoteStat } from './photoPicker/jointRank';
import type { ChallengeText, IgnoreWords, PickerPhoto } from '../types/photoPicker';
import type { FillLogger } from '../types/autoFill';
import type { SnapImage } from '../types/gurushots';
import type { ZeroShotImageClassificationPipeline } from '@huggingface/transformers';
import { errorMessage } from '../errorMessage';
import * as logger from '../logger';
import { getSetting } from '../settings';

const MAX_IMAGES = 12;
// Thresholds are on SigLIP's logit scale, measured on live GuruShots
// challenges (2026-09-24). A prompt describes something visible when at least
// one shortlisted photo reaches ABSTAIN_LOGIT for it: concrete themes peaked
// between -5.7 (Metal & Wood) and -1.1 (Smoke-Filled Scenes), while
// "Exclusively for GuruShots" (-7.7) and "It's all About Balance" (-7.8) never
// did, so those keep the tag order instead of an arbitrary visual one.
const ABSTAIN_LOGIT = -6.5;
const WARM_PALETTE_PROMPT = 'a photo dominated by warm colors such as red, orange or yellow';
// SigLIP reads 64 text tokens; two sentences of a description fit well within.
const MAX_DESCRIPTION_CHARS = 200;
// GuruShots appends the same rewards/sign-off text to every description.
const BOILERPLATE_RE = /join our challenge|participation reward|elite level reward|allstar level reward|good luck/i;
const HTML_ENTITIES = Object.freeze({ '&amp;': '&', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' });

type ClassifierSession = {
    classifier: ZeroShotImageClassificationPipeline;
    threads: number | null;
    active: number;
    onIdle?: () => void;
};

let classifierSession: ClassifierSession | undefined;
let acquisitions = Promise.resolve();
let bundledPromise: Promise<boolean> | undefined;

/**
 * Whether this build ships the model. Lite builds (`build:*:lite`) leave it
 * and its inference runtime out, so the visual check is skipped without a
 * warning and the update check stays on the lite downloads. The answer is
 * the platform's, memoized.
 */
const hasBundledModel = (): Promise<boolean> => {
    if (!bundledPromise) bundledPromise = platform().assets.visionModel.bundled();
    return bundledPromise;
};

/**
 * The transformers library and the pipeline come from the platform (the SEA
 * build's extracted runtime, else the package import); the model location,
 * the device and the wasm setup are its answers too.
 */
const loadClassifier = async (threads: number | null): Promise<ZeroShotImageClassificationPipeline> => {
    const visionModel = platform().assets.visionModel;
    const { env, pipeline } = await visionModel.loadTransformers();
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = visionModel.location();
    if (visionModel.device === 'wasm') {
        // The library types every build's onnx env as Partial; the wasm
        // device this branch runs on always has the wasm backend.
        env.backends.onnx.wasm!.wasmPaths = './';
        env.backends.onnx.wasm!.numThreads = 1;
    }
    await visionModel.configureTransformers?.(env);
    return pipeline('zero-shot-image-classification', 'vision-model', {
        dtype: 'q8',
        device: visionModel.device,
        ...(threads === null ? {} : { session_options: { intraOpNumThreads: threads } }),
    });
};

const configuredThreads = (): number | null => {
    const model = platform().assets.visionModel;
    if (model.device === 'wasm') return null;
    const threads = getSetting('visionThreads');
    return threads === 0 ? model.cpuThreadLimit : threads;
};

const reserveClassifier = async (): Promise<ClassifierSession> => {
    let threads = configuredThreads();
    const previous = classifierSession;
    if (previous && previous.threads !== threads) {
        if (previous.active > 0) {
            await new Promise<void>((resolve) => {
                previous.onIdle = resolve;
            });
            threads = configuredThreads();
        }
        if (previous.threads !== threads) {
            await previous.classifier.dispose();
            classifierSession = undefined;
        }
    }
    classifierSession ??= { classifier: await loadClassifier(threads), threads, active: 0 };
    classifierSession.active++;
    return classifierSession;
};

/** Serialize acquisition, while letting operations with the same count share the session. */
const withClassifier = async <T>(run: (classifier: ZeroShotImageClassificationPipeline) => Promise<T>): Promise<T> => {
    const reservation = acquisitions.then(reserveClassifier);
    acquisitions = reservation.then(
        () => undefined,
        () => undefined,
    );
    const session = await reservation;
    try {
        return await run(session.classifier);
    } finally {
        if (--session.active === 0) {
            session.onIdle?.();
            session.onIdle = undefined;
        }
    }
};

/**
 * The description's own statement of the subject: "Share your best photos of
 * balloons. Special occasion balloons, hot air balloons…". HTML and the shared
 * rewards text are removed; '' when nothing descriptive is left.
 *
 * @param message - challenge.welcome_message
 */
const descriptionLead = (message: string | undefined): string => {
    if (typeof message !== 'string') return '';
    let text = stripTags(message)
        .replace(
            /&(?:amp|quot|#39|apos|nbsp);/g,
            // The pattern only matches the table's own keys.
            (entity) => HTML_ENTITIES[entity as keyof typeof HTML_ENTITIES],
        )
        .replace(/\s+/g, ' ')
        .trim();
    const boilerplate = text.search(BOILERPLATE_RE);
    if (boilerplate >= 0) text = text.slice(0, boilerplate);
    const sentences = text.match(/[^.!?]+[.!?]*/g) || [];
    return sentences.slice(0, 2).join('').trim().slice(0, MAX_DESCRIPTION_CHARS).trim();
};

/**
 * Text prompts for a challenge: its eye-contact interpretation, or its title subject plus the description lead
 * when there is one. Empty when the title names nothing visual — the
 * description of a meta challenge ("Photo of the Day") is about the contest,
 * not the picture, so it is never used alone.
 */
const challengePrompts = (challenge: ChallengeText | null | undefined, ignoreWords: IgnoreWords = null): string[] => {
    const theme = readChallengeTheme(challenge, ignoreWords);
    if (theme.kind === 'warm-palette') return [WARM_PALETTE_PROMPT];
    if (theme.kind === 'seating') return ['a photo of a person or animal sitting, or a chair, bench, or stool'];
    if (theme.kind === 'eye-contact')
        return ['a portrait with the subject looking directly at the viewer and making eye contact'];
    const subject = visualSubjectWords(challenge, ignoreWords);
    if (subject.length === 0) return [];
    const lead = descriptionLead(challenge?.welcome_message);
    return [`a photo of ${subject.join(' ')}`, ...(lead ? [lead] : [])];
};

/**
 * @param score - a missing score reads as NaN, which the caller rejects
 */
const toLogit = (score: number | undefined): number => {
    const p = Math.min(Math.max(score as number, 1e-12), 1 - 1e-12);
    return Math.log(p / (1 - p));
};

const scorablePhotos = (ids: string[], byId: ReadonlyMap<string, PickerPhoto>, allowPartial: boolean) => {
    const candidates: Array<{ id: string; url: string }> = [];
    for (const id of ids) {
        const url = entryPhotoUrl(byId.get(String(id)), { size: 256, fit: true });
        if (url) candidates.push({ id, url });
        else if (!allowPartial) return [];
    }
    return candidates;
};

const scoreCandidates = (
    candidates: Array<{ id: string; url: string }>,
    prompts: string[],
    allowPartial: boolean,
    canCheckBatch?: () => boolean,
) =>
    withClassifier(async (classifier) => {
        if (canCheckBatch?.() === false) return 'cancelled' as const;
        const scored: Array<{ id: string; logits: number[] }> = [];
        for (const { id, url } of candidates) {
            try {
                const results = await classifier(url, prompts);
                const logits = prompts.map((prompt) => toLogit(results?.find?.((r) => r.label === prompt)?.score));
                if (logits.every(Number.isFinite)) scored.push({ id, logits });
                else if (!allowPartial) return null;
            } catch (error) {
                if (!allowPartial) throw error;
                // A failed thumbnail leaves the other palette scores usable.
            }
        }
        return scored.length > 0 ? scored : null;
    });

/**
 * What the joint ranking of the accepted photos reads: their tier values, a
 * votes lookup that must not reject (rankVisually wraps the caller's), and where
 * the per-photo terms go for the log.
 */
interface JointContext {
    inputs: ReadonlyMap<string, JointInput>;
    loadVotes: (ids: string[]) => Promise<Map<string, VoteStat>>;
    onBreakdown?: (breakdown: JointBreakdown) => void;
    minimumFit?: number;
}

/**
 * Each photo's fit — the mean of its per-prompt logits; taking the best prompt
 * instead let fog, read by the title prompt as "smoke filled scenes", set a bar
 * that rejected the real smoke photo the description prompt preferred — and the
 * split at the floor, one OFF_THEME_MARGIN below the best fit.
 *
 * @param scored - in tag/popularity order; the accepted photos keep that order
 * @returns null to abstain: no photo reaches ABSTAIN_LOGIT, so the model could not judge the theme
 */
const splitByFit = (scored: Array<{ id: string; logits: number[] }>, minimumFit = -Infinity) => {
    if (scored.length === 0) return null;
    const peak = Math.max(...scored.flatMap((item) => item.logits));
    if (peak < ABSTAIN_LOGIT) return null;
    const fits = scored.map((item) => ({
        id: item.id,
        fit: item.logits.reduce((sum, logit) => sum + logit, 0) / item.logits.length,
    }));
    const floor = Math.max(minimumFit, Math.max(...fits.map((item) => item.fit)) - OFF_THEME_MARGIN);
    return {
        accepted: fits.filter((item) => item.fit >= floor),
        rejected: fits.filter((item) => item.fit < floor).sort((a, b) => b.fit - a.fit),
        floor,
    };
};

/**
 * The accepted photos in joint order. Two or more are needed for there to be
 * anything to weigh; votes are looked up for them alone.
 */
const jointAccepted = async (
    accepted: Array<{ id: string; fit: number }>,
    floor: number,
    { inputs, loadVotes, onBreakdown }: JointContext,
): Promise<string[]> => {
    const votes = await loadVotes(accepted.map((item) => item.id));
    const { ids, breakdown } = jointOrder(
        accepted.map(({ id, fit }) => ({
            id,
            fit,
            // The ids are the shortlist's, which the caller built the inputs from.
            ...inputs.get(id)!,
            votes: votes.get(id)?.votes ?? 0,
            statsKnown: votes.get(id)?.statsKnown ?? false,
        })),
        { floor },
    );
    onBreakdown?.(breakdown);
    return ids;
};

/**
 * Order shortlisted photos by visual fit. Photos the model finds clearly
 * off-theme go behind the accepted ones, by fit. With `joint` the accepted
 * photos are ordered by theme, fit and votes together (see jointAccepted);
 * without it they keep the incoming order.
 *
 * @param scored - in tag/popularity order
 * @param onAccepted - told which photos fit; never called on an abstain, where
 *   the model could not judge the theme and so holds no evidence either way
 * @returns ids, accepted photos first; null to abstain
 */
const orderByVisualFit = async (
    scored: Array<{ id: string; logits: number[] }>,
    onAccepted?: (ids: Set<string>) => void,
    joint?: JointContext,
): Promise<string[] | null> => {
    const split = splitByFit(scored, joint?.minimumFit);
    if (!split) return null;
    const { accepted, rejected, floor } = split;
    onAccepted?.(new Set(accepted.map((item) => item.id)));
    const acceptedIds =
        joint && accepted.length >= 2 ? await jointAccepted(accepted, floor, joint) : accepted.map((item) => item.id);
    return [...acceptedIds, ...rejected.map((item) => item.id)];
};

const rankVisualBatch = async (
    scores: Parameters<typeof orderByVisualFit>[0],
    onVisualEvidence: Parameters<typeof orderByVisualFit>[1],
    { inputs, loadVotes, minimumFit }: JointContext,
    onVotesError: (error: unknown) => void,
) => {
    let breakdown: JointBreakdown = {};
    const order = await orderByVisualFit(scores, onVisualEvidence, {
        inputs,
        minimumFit,
        // A votes lookup that fails must not lose the vision split: the photos count as unknown.
        loadVotes: async (ids) => {
            try {
                return await loadVotes(ids);
            } catch (error) {
                onVotesError(error);
                return new Map();
            }
        },
        onBreakdown: (terms) => {
            breakdown = terms;
        },
    });
    return { order, breakdown };
};

const visualOrderMessage = (original: string[], picked: string[], challengeTag: string): string =>
    picked.some((id, index) => id !== original[index])
        ? `Visual check re-ranked picks for ${challengeTag}: ${original.map(oneLine).join(', ')} → ${picked.map(oneLine).join(', ')}`
        : `Visual check kept pick order for ${challengeTag}: no replacement ranked higher`;

/**
 * Re-rank the head of a tag-ranked shortlist by what the photos show.
 *
 * @param rankedIds - photo ids, best tag/popularity match first
 * @param eligible - photo records (id + member_id) for the ids
 * @param jointInputs - the tier values of the ranked photos, by id (jointInputsOf)
 * @param loadVotes - the votes of the photos the model accepted, asked only when it accepted two or more
 * @returns up to wantCount ids, or none on abstention when requested
 */
const rankVisually = async (
    challenge: ChallengeText | null | undefined,
    rankedIds: string[],
    eligible: PickerPhoto[],
    wantCount: number,
    {
        logger,
        ignoreWords = null,
        onVisualEvidence,
        skipOnAbstain = false,
        jointInputs,
        loadVotes,
        canCheckBatch,
    }: {
        logger: FillLogger;
        ignoreWords?: IgnoreWords;
        onVisualEvidence?: (acceptedIds: Set<string>) => void;
        skipOnAbstain?: boolean;
        jointInputs: ReadonlyMap<string, JointInput>;
        loadVotes: (ids: string[]) => Promise<Map<string, VoteStat>>;
        canCheckBatch?: () => boolean;
    },
): Promise<string[]> => {
    const original = rankedIds.slice(0, wantCount);
    // The prompts tokenise the title in compound mode, which reads the
    // lexicon's table — load it before reading the title. Never rejects.
    await lexicon.isAvailable();
    const prompts = challengePrompts(challenge, ignoreWords);
    const warmPalette = prompts[0] === WARM_PALETTE_PROMPT;
    const requirePaletteMatch = warmPalette && skipOnAbstain;
    const log = logger.withCategory('autoSubmit');
    const fallback = (reason: string, detail: unknown = null, skip = requirePaletteMatch) => {
        const outcome = skip ? '. No photo selected.' : '; kept tag order';
        log.info(`Visual check ${reason} for ${logger.challengeTag(challenge)}${outcome}`, detail);
        return skip ? [] : original;
    };
    if (prompts.length === 0 || rankedIds.length === 0) return fallback('skipped: no visual subject or candidates');
    const batchSize = Math.max(MAX_IMAGES, wantCount);
    const byId = new Map(eligible.map((photo) => [String(photo.id), photo]));
    const allowPartialUrls = warmPalette || canCheckBatch !== undefined;
    try {
        for (let offset = 0; ; offset += batchSize) {
            if (canCheckBatch?.() === false) return original;
            const end = offset + batchSize;
            const hasAnotherBatch = canCheckBatch !== undefined && end < rankedIds.length;
            const candidates = scorablePhotos(rankedIds.slice(offset, end), byId, allowPartialUrls);
            if (candidates.length === 0) {
                if (hasAnotherBatch) continue;
                return fallback('skipped: candidate photo URL unavailable');
            }
            if (!(await hasBundledModel())) return fallback('skipped: model unavailable');
            const scored = await scoreCandidates(candidates, prompts, warmPalette, canCheckBatch);
            if (scored === 'cancelled') return original;
            if (!scored) return fallback('found invalid model scores');
            const { order, breakdown } = await rankVisualBatch(
                scored,
                onVisualEvidence,
                {
                    inputs: jointInputs,
                    loadVotes,
                    // A strong palette match must not make a weak candidate count as confirmed.
                    minimumFit: warmPalette ? ABSTAIN_LOGIT : -Infinity,
                },
                (error) =>
                    log.debug(
                        `Visual check could not read the votes for ${logger.challengeTag(challenge)}: ${errorMessage(error) || error}`,
                        null,
                    ),
            );
            const detail = { prompts, scores: scored };
            if (order === null) {
                if (hasAnotherBatch) continue;
                return fallback('abstained', detail, skipOnAbstain);
            }
            const picked = order.slice(0, wantCount);
            picked.push(...rankedIds.slice(end, end + wantCount - picked.length));
            log.info(visualOrderMessage(original, picked, logger.challengeTag(challenge)), {
                ...detail,
                joint: breakdown,
            });
            return picked;
        }
    } catch (error) {
        log.warning(
            `Visual check unavailable for ${logger.challengeTag(challenge)}: ${errorMessage(error) || error}`,
            null,
        );
        return requirePaletteMatch ? [] : original;
    }
};

// A Snap question is "Does the <subject> look <predicate>?"; the predicate's words decide which way it reads.
const SNAP_CAPTION_RE = /^(?:do|does|is|are)\s+(?:the\s+)?(.+?)\s+(?:look|looks|seem|seems|appear|appears)\s+(.+?)\?$/i;
const SNAP_NEGATIVE_RE =
    /\b(?:unnatural|unrealistic|fake|artificial|edited|over-edited|overdone|overprocessed|over-processed|exaggerated)\b/;
const SNAP_POSITIVE_RE = /\b(?:natural|realistic|believable|real|authentic|convincing|plausible)\b/;
// A negation flips what the words around it mean, so a predicate that has one is not read.
const SNAP_NEGATION_RE = /\b(?:not|never|no|hardly|less)\b/;
/** How much of a Snap caption is read (and logged). */
const SNAP_CAPTION_MAX_CHARS = 200;
const SNAP_SCORE_DESCRIPTIONS = [
    'unusable picture',
    'very poor picture quality',
    'poor picture quality',
    'fair picture quality',
    'good picture quality',
    'very good picture quality',
    'excellent picture quality',
] as const;

const JPEG_DATA_URL_PREFIX = 'data:image/jpeg;base64,';

const jpegBlobFromDataUrl = (frame: string): Blob | null => {
    if (!frame.startsWith(JPEG_DATA_URL_PREFIX)) return null;
    const encoded = frame.slice(JPEG_DATA_URL_PREFIX.length);
    if (encoded === '') return null;
    try {
        const bytes = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
        return new Blob([bytes], { type: 'image/jpeg' });
    } catch {
        return null;
    }
};

const validSnapScoreInput = (caption: string, maxScore: number): boolean =>
    Number.isInteger(maxScore) && maxScore >= 2 && caption.trim() !== '';

const snapScorePrompts = (caption: string): string[] => {
    const text = caption.slice(0, SNAP_CAPTION_MAX_CHARS + MAX_DESCRIPTION_CHARS);
    return SNAP_SCORE_DESCRIPTIONS.map((description) => `${description}. Server caption: ${text}`);
};

/** A photo, or the sampled frames of a video. */
export type SnapVisual = SnapImage | readonly string[];

// What the classifier reads for one item: the photo's URL, or the three sampled frames. null when unusable.
const snapInputs = (visual: SnapVisual): Array<string | Blob> | null => {
    if ('imageId' in visual) {
        const url = entryPhotoUrl({ id: visual.imageId, member_id: visual.memberId }, { size: 512, fit: true });
        return url ? [url] : null;
    }
    if (visual.length !== 3) return null;
    const blobs = visual.map(jpegBlobFromDataUrl).filter((blob) => blob !== null);
    return blobs.length === visual.length ? blobs : null;
};

const snapQualityRating = async (
    classifier: ZeroShotImageClassificationPipeline,
    image: string | Blob,
    prompts: readonly string[],
    maxScore: number,
): Promise<number | null> => {
    const results = await classifier(image, [...prompts]);
    let highestIndex = 0;
    let highestLogit = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < prompts.length; index++) {
        const prompt = prompts[index];
        const score = results?.find?.((result) => result.label === prompt)?.score;
        if (typeof score !== 'number' || !Number.isFinite(score)) return null;
        const logit = toLogit(score);
        // Strictly greater keeps the lower category when two logits tie.
        if (logit > highestLogit) {
            highestIndex = index;
            highestLogit = logit;
        }
    }
    return 1 + (highestIndex * (maxScore - 1)) / (SNAP_SCORE_DESCRIPTIONS.length - 1);
};

/**
 * The mean of `rate` over the inputs. null, without a log, without the model or once `signal` is aborted (checked
 * before each input), and when an input cannot be rated; a failure is logged.
 */
const meanSnapRating = async (
    media: string,
    inputs: ReadonlyArray<string | Blob>,
    rate: (classifier: ZeroShotImageClassificationPipeline, input: string | Blob) => Promise<number | null>,
    signal?: AbortSignal,
): Promise<number | null> => {
    try {
        if (!(await hasBundledModel())) return null;
        return await withClassifier(async (classifier) => {
            const ratings: number[] = [];
            for (const input of inputs) {
                if (signal?.aborted) return null;
                const rating = await rate(classifier, input);
                if (rating === null) return null;
                ratings.push(rating);
            }
            return ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length;
        });
    } catch (error) {
        logger
            .withCategory('turbo')
            .warning(`Snap ${media} judgment unavailable: ${errorMessage(error) || error}`, null);
        return null;
    }
};

/**
 * The two text prompts a Snap caption ("Does the soft, even light look natural?") is judged against.
 *
 * @returns null when the caption is not a question of a known shape, or its predicate is negated or mixes a
 * negative word with a positive one
 */
const snapPrompts = (caption: string): { yes: string; no: string } | null => {
    const match = SNAP_CAPTION_RE.exec(caption.trim().slice(0, SNAP_CAPTION_MAX_CHARS));
    if (!match) return null;
    const [, subject, predicate] = match;
    const words = predicate.toLowerCase().replace(/\bun-/g, 'un');
    if (SNAP_NEGATION_RE.test(words)) return null;
    const negative = SNAP_NEGATIVE_RE.test(words);
    const positive = SNAP_POSITIVE_RE.test(words);
    if (negative === positive) return null;
    const yes = `a photo where the ${subject} look ${predicate}`;
    return negative
        ? { yes, no: `a photo where the ${subject} look natural and realistic` }
        : { yes, no: `a photo where the ${subject} look artificial, fake and over-edited` };
};

export interface SnapJudgment {
    answer: 'yes' | 'no';
    yesLogit: number;
    noLogit: number;
}

/**
 * Answers a Snap question about one photo: whichever of the two prompts the model scores higher.
 *
 * @returns null when the caption is not understood, the model is unavailable or it gives no valid score, or (without
 * a log) when `signal` is aborted before the classifier runs
 */
const judgeSnapImage = async (
    caption: string,
    image: SnapImage,
    signal?: AbortSignal,
): Promise<SnapJudgment | null> => {
    const prompts = snapPrompts(caption);
    if (!prompts) return null;
    const url = entryPhotoUrl({ id: image.imageId, member_id: image.memberId }, { size: 512, fit: true });
    if (!url) return null;
    const noJudgment = (reason: string): null => {
        logger.withCategory('turbo').warning(`Snap judgment ${reason}`, null);
        return null;
    };
    try {
        if (!(await hasBundledModel())) return null;
        return await withClassifier(async (classifier) => {
            if (signal?.aborted) return null;
            const results = await classifier(url, [prompts.yes, prompts.no]);
            const yesLogit = toLogit(results?.find?.((r) => r.label === prompts.yes)?.score);
            const noLogit = toLogit(results?.find?.((r) => r.label === prompts.no)?.score);
            if (!Number.isFinite(yesLogit) || !Number.isFinite(noLogit))
                return noJudgment('found invalid model scores');
            return { answer: yesLogit >= noLogit ? 'yes' : 'no', yesLogit, noLogit };
        });
    } catch (error) {
        return noJudgment(`unavailable: ${errorMessage(error) || error}`);
    }
};

/** The 1-to-maxScore quality rating of a photo or of sampled frames, rounded to a whole score. */
const judgeSnapQuality = async (
    caption: string,
    visual: SnapVisual,
    maxScore: number,
    signal?: AbortSignal,
): Promise<number | null> => {
    const inputs = snapInputs(visual);
    if (!inputs || !validSnapScoreInput(caption, maxScore)) return null;
    const prompts = snapScorePrompts(caption);
    const mean = await meanSnapRating(
        'imageId' in visual ? 'photo' : 'video',
        inputs,
        (classifier, input) => snapQualityRating(classifier, input, prompts, maxScore),
        signal,
    );
    return mean === null ? null : Math.min(maxScore, Math.max(1, Math.round(mean)));
};

/**
 * How well a photo, or the sampled frames of a video, matches a round's question: the mean raw logit of the caption
 * and the description. Comparable between the items judged with the same two texts; it is not a score to send. This
 * is an uncalibrated heuristic.
 *
 * @returns null when the item cannot be judged, or (without a log) once `signal` is aborted
 */
const judgeSnapFit = async (
    caption: string,
    description: string,
    visual: SnapVisual,
    signal?: AbortSignal,
): Promise<number | null> => {
    const inputs = snapInputs(visual);
    const prompts = [
        caption.trim().slice(0, SNAP_CAPTION_MAX_CHARS),
        description.trim().slice(0, MAX_DESCRIPTION_CHARS),
    ].filter(Boolean);
    if (!inputs || prompts.length === 0) return null;
    return meanSnapRating(
        'imageId' in visual ? 'photo' : 'video',
        inputs,
        async (classifier, input) => {
            const results = await classifier(input, prompts);
            const logits = prompts.map((prompt) => toLogit(results?.find?.((r) => r.label === prompt)?.score));
            if (!logits.every(Number.isFinite)) {
                logger.withCategory('turbo').warning('Snap judgment found invalid model scores', null);
                return null;
            }
            return logits.reduce((sum, logit) => sum + logit, 0) / logits.length;
        },
        signal,
    );
};

const __resetForTests = () => {
    classifierSession = undefined;
    acquisitions = Promise.resolve();
    bundledPromise = undefined;
};

export {
    rankVisually,
    hasBundledModel,
    orderByVisualFit,
    challengePrompts,
    descriptionLead,
    snapPrompts,
    SNAP_CAPTION_MAX_CHARS,
    SNAP_SCORE_DESCRIPTIONS,
    judgeSnapImage,
    judgeSnapQuality,
    judgeSnapFit,
    __resetForTests,
};
