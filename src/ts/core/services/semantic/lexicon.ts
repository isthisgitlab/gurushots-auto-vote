/**
 * Static word-vector lexicon backend.
 *
 * Loads the pruned, int8-quantized GloVe vector table shipped with the app
 * (v2 packed format — see scripts/build-lexicon.ts and fetch-embeddings.ts)
 * and turns a list of words into a single mean-pooled unit vector. The vectors
 * are REAL pretrained embeddings, so similarity is graded: "feline" vs "cat"
 * scores high (same meaning), "cat" vs "lion" moderate (related), "cat" vs
 * "skyscraper" near noise — the synonym gap the lexical matcher can't bridge,
 * without being limited to a hand-curated cluster list.
 *
 * Pure JS, no native deps: runs in Electron, the CLI single binary, the Android
 * WebView and the Android headless background service. Tokens are normalized
 * with the matcher's own stemmer so lookups line up with the stored stems.
 */

import { loadLexiconAsset } from './assets';
import { stem } from '../photoPicker/stem';

import type { LexiconTable, RawLexicon } from '../../types/semantic';

// undefined = not initialized, null = unavailable, { dims, words: Map } = ready
let table: LexiconTable | null | undefined;
let initPromise: Promise<LexiconTable | null> | null = null;

/**
 * Decode one packed base64 vector to signed int8 bytes. The builder writes
 * two's-complement bytes, so both branches must reinterpret explicitly:
 * Buffer yields unsigned 0..255 (viewed through Int8Array), and atob yields
 * char codes 0..255 (shifted by hand). Getting the sign wrong would corrupt
 * every negative component SILENTLY — tests/services/semantic/lexicon.test.ts
 * round-trips known negative values through BOTH branches to pin this down.
 * Returns null for anything malformed.
 */
const decodeBase64Int8 = (str: unknown): Int8Array | null => {
    if (typeof str !== 'string' || str.length === 0) return null;
    try {
        if (typeof Buffer !== 'undefined' && typeof Buffer.from === 'function') {
            const buf = Buffer.from(str, 'base64');
            return new Int8Array(buf.buffer, buf.byteOffset, buf.length);
        }
        // Android WebView path — no Buffer, atob is always available there.
        const bin = atob(str);
        const out = new Int8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
            const code = bin.charCodeAt(i);
            out[i] = code > 127 ? code - 256 : code;
        }
        return out;
    } catch {
        return null;
    }
};

// The concreteness direction build-lexicon.ts derives from the table itself
// (see concreteness below). Optional: an asset without one — or with one that
// does not fit this table — just leaves concreteness() returning null, which
// every caller already reads as "no opinion".
const readAxis = (axis: unknown, dims: number): Float64Array | null => {
    if (!Array.isArray(axis) || axis.length !== dims || !axis.every(Number.isFinite)) return null;
    return Float64Array.from(axis);
};

const buildTable = (raw: RawLexicon | null | undefined): LexiconTable | null => {
    if (!raw || typeof raw !== 'object' || raw.version !== 2 || !raw.packed || typeof raw.packed !== 'object') {
        return null;
    }
    if (!Number.isFinite(raw.dims) || !Number.isFinite(raw.scale)) return null;
    // Both checked finite just above.
    const dims = raw.dims as number;
    const scale = raw.scale as number;
    const words: Map<string, Float32Array> = new Map();
    for (const key of Object.keys(raw.packed)) {
        const bytes = decodeBase64Int8(raw.packed[key]);
        if (!bytes || bytes.length !== dims) continue;
        // Float32 on purpose: the values carry int8 precision, and at ~32k
        // entries f64 would double the resident table for nothing. embed()
        // still accumulates in f64.
        const vec = new Float32Array(dims);
        for (let i = 0; i < dims; i++) vec[i] = bytes[i] * scale;
        words.set(key, vec);
    }
    return words.size > 0
        ? {
              dims,
              words,
              surfaces: raw.surfaces || {},
              axis: readAxis(raw.concreteAxis, dims),
              searchGroups: raw.searchGroups || [],
          }
        : null;
};

/**
 * Load the lexicon once. Idempotent; concurrent callers share the load.
 */
const init = (): Promise<LexiconTable | null> => {
    if (table !== undefined) return Promise.resolve(table);
    if (!initPromise) {
        initPromise = (async () => {
            table = buildTable(await loadLexiconAsset());
            return table;
        })();
    }
    return initPromise;
};

const isAvailable = async () => (await init()) != null;

const stemToken = (t: string): string => stem(t.toLowerCase());

const vectorFor = (tbl: Pick<LexiconTable, 'words'>, tok: string): Float32Array | undefined =>
    tbl.words.get(stemToken(tok));

/**
 * Mean-pool the vectors of the in-vocabulary stems among `tokens`, then
 * normalize to a unit vector. Returns null when none of the tokens are in the
 * lexicon (no signal to contribute).
 *
 * Takes the table explicitly so scripts/build-lexicon.ts pools the concreteness
 * poles with exactly the arithmetic the runtime scores against; embed() below
 * is this over the loaded table.
 */
const embedIn = (
    tbl: { dims: number; words: Map<string, Float32Array> } | null | undefined,
    tokens: Array<string>,
): Float64Array | null => {
    if (!tbl || !Array.isArray(tokens) || tokens.length === 0) return null;
    const dims = tbl.dims;
    const acc = new Float64Array(dims);
    let hits = 0;
    for (const tok of tokens) {
        const vec = vectorFor(tbl, tok);
        if (!vec) continue;
        for (let i = 0; i < dims; i++) acc[i] += vec[i];
        hits++;
    }
    if (hits === 0) return null;
    let norm = 0;
    for (let i = 0; i < dims; i++) norm += acc[i] * acc[i];
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < dims; i++) acc[i] /= norm;
    return acc;
};

const embed = (tokens: Array<string>): Float64Array | null => embedIn(table, tokens);
const hasVector = (token: string) => Boolean(table && vectorFor(table, token));
/**
 * Whether the table holds the hyphen-joined `words` as one compound: the merge
 * (stemming.ts mergeCompounds) consults this per candidate window, and embed()
 * resolves the merged token through the same vectorFor lookup, so a merge and
 * its vector cannot disagree. False when the table is not loaded.
 */
const compoundOf = (words: readonly string[]): boolean => hasVector(words.join('-'));

const MAX_RELATED_SEARCH_TERMS = 6;
const GENERIC_SEARCH_FLOOR = 0.76;
// Distributional vectors put contrasting labels in similar contexts. Those
// labels must not become tag-search substitutes for one another.
const CONTRASTING_SEARCH_TERMS = new Map<string, string[]>(
    (
        [
            ['indoor', ['outdoor']],
            ['outdoor', ['indoor']],
            ['dry', ['wet']],
            ['wet', ['dry']],
            ['small', ['large', 'larger']],
            ['large', ['small']],
            ['larger', ['small']],
            ['up', ['down']],
            ['down', ['up']],
            ['north', ['south', 'east', 'west']],
            ['south', ['north', 'east', 'west']],
            ['east', ['north', 'south', 'west']],
            ['west', ['north', 'south', 'east']],
            ['horizontal', ['vertical']],
            ['vertical', ['horizontal']],
            ['above', ['below']],
            ['below', ['above']],
            ['summer', ['winter']],
            ['winter', ['summer']],
            ['cat', ['dog']],
            ['dog', ['cat']],
            ['sunrise', ['sunset']],
            ['sunset', ['sunrise']],
            ['spring', ['autumn']],
            ['autumn', ['spring']],
            ['red', ['blue']],
            ['blue', ['red']],
            ['male', ['female']],
            ['female', ['male']],
        ] satisfies [string, string[]][]
    ).map(([word, opposites]) => [stemToken(word), opposites.map(stemToken)]),
);

const relatedSearchWord = (subject: string, label: string): boolean => {
    const subjectStem = stemToken(subject);
    const labelStem = stemToken(label);
    if (CONTRASTING_SEARCH_TERMS.get(subjectStem)?.includes(labelStem)) return false;
    const subjectVector = embed([subject]);
    const labelVector = embed([label]);
    return subjectVector !== null && labelVector !== null && cosine(subjectVector, labelVector) >= GENERIC_SEARCH_FLOOR;
};

const nearestSearchTerms = (term: string): string[] => {
    const query = embed([term]);
    if (!query) return [];
    // embed() only returns a vector from a loaded table.
    const loaded = table as LexiconTable;
    const termStem = stemToken(term);
    const contrasting = CONTRASTING_SEARCH_TERMS.get(termStem) || [];
    const matches: Array<{ word: string; score: number }> = [];
    for (const [key, vec] of loaded.words) {
        if (key === termStem || contrasting.includes(key)) continue;
        let dot = 0;
        let norm = 0;
        for (let i = 0; i < vec.length; i++) {
            dot += query[i] * vec[i];
            norm += vec[i] * vec[i];
        }
        const score = dot / Math.sqrt(norm);
        if (score >= GENERIC_SEARCH_FLOOR) {
            matches.push({ word: Object.hasOwn(loaded.surfaces, key) ? loaded.surfaces[key] : key, score });
        }
    }
    return matches
        .sort((a, b) => b.score - a.score)
        .slice(0, MAX_RELATED_SEARCH_TERMS)
        .map(({ word }) => word);
};

const interleaveSearchTerms = (groups: readonly (readonly string[])[], terms: readonly string[]): string[] => {
    const seen = new Set(terms.map(stemToken));
    const related = [];
    const width = Math.max(0, ...groups.map((group) => group.length));
    for (let i = 0; i < width && related.length < MAX_RELATED_SEARCH_TERMS; i++) {
        for (const group of groups) {
            const word = group[i];
            if (!word || seen.has(stemToken(word))) continue;
            seen.add(stemToken(word));
            related.push(word);
            if (related.length === MAX_RELATED_SEARCH_TERMS) return related;
        }
    }
    return related;
};

const relatedSearchTerms = (terms: readonly string[]): string[] => {
    if (!table || !Array.isArray(terms)) return [];
    const loaded = table;
    const groups = terms.map((term) => {
        const curated = interleaveSearchTerms(
            loaded.searchGroups
                .filter((group) => group.triggers.some((word) => stemToken(word) === stemToken(term)))
                .map((group) => group.words),
            [term],
        );
        return curated.length ? curated : nearestSearchTerms(term);
    });
    // The authored groups cover common themes. Other words use nearby source
    // words from the bundled generic vocabulary; interleaving keeps each
    // title subject represented under the fixed server-search limit.
    return interleaveSearchTerms(groups, terms);
};

// Cosine similarity. Both inputs come from embed() and are already unit
// vectors, so the dot product is the cosine.
const cosine = (a: ArrayLike<number> | null | undefined, b: ArrayLike<number> | null | undefined): number => {
    if (!a || !b || a.length !== b.length) return 0;
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
    return dot;
};

/**
 * How much `token` names a photographable THING rather than an idea, as a
 * cosine in -1..1 (positive = concrete). Null when the lexicon is not loaded,
 * the asset carries no axis, or the word is out of vocabulary.
 *
 * The axis is the direction from an abstract pole (a handful of anchor words
 * like "idea", "feeling", "success") to the centroid of every curated visual
 * subject in scripts/lexicon-concepts.json — the "semantic axis" construction
 * (An, Kwak & Ahn 2018). It is a PROPERTY OF THE VECTOR SPACE, not a list: a
 * title word nobody has ever authored still lands somewhere on it, which is the
 * point — challenge names change every week, and "Balloon Fun" must read as
 * balloons without anyone having written down that "fun" is not a subject.
 * scripts/validate-lexicon.ts gates the build on real titles reading correctly.
 */
const concreteness = (token: string): number | null => {
    if (!table || !table.axis) return null;
    const vec = embed([token]);
    return vec ? cosine(vec, table.axis) : null;
};

// Test-only: drop the loaded table so a test can re-init from a fresh asset.
const __resetForTests = () => {
    table = undefined;
    initPromise = null;
};

export {
    init,
    isAvailable,
    embed,
    embedIn,
    hasVector,
    compoundOf,
    relatedSearchTerms,
    relatedSearchWord,
    cosine,
    concreteness,
    buildTable,
    __resetForTests,
};
