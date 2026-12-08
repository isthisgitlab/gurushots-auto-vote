/**
 * Photo picker — the light stemmer every matcher shares. Kept free of imports
 * so both the tokeniser (stemming.ts) and the semantic lexicon
 * (semantic/lexicon.ts) can use it without an import cycle.
 */

// Bases that take '-es' rather than a bare '-s'. 'ss' is listed explicitly
// because a single trailing 's' is ambiguous — 'glass'+es vs 'hous'+e+s — and
// only the doubled form is reliably a sibilant base ('glasses'→'glass' while
// 'houses'→'house').
const SIBILANT_ES_RE = /(?:x|z|ch|sh|ss)$/;
const IRREGULAR_ES_BASES = new Set(['bus', 'gas', 'hero', 'potato', 'tomato']);
// These bases lose a silent e before the inflection; a prefix alone is ambiguous.
const SILENT_E_BASES = new Set(['bik', 'chang', 'danc', 'din', 'hop', 'rid', 'skat', 'slid']);

const stemInflectedVerb = (word: string): string => {
    const base = word.slice(0, word.endsWith('ing') ? -3 : -2);
    if (base.includes('-')) return base;
    if (SILENT_E_BASES.has(base)) return `${base}e`;
    if (base === 'travell' || base === 'controll') return base.slice(0, -1);
    if (base.at(-1) === base.at(-2) && /[^aeiou][aeiou][bdgmnprt]$/.test(base.slice(0, -1))) return base.slice(0, -1);
    return base;
};

/**
 * Light suffix stemmer covering the common inflected forms that show
 * up in challenge text vs. vision labels: plurals (flowers→flower),
 * gerunds (jumping→jump), past tense (jumped→jump), 'ies' nouns
 * (categories→category). Inflection residues are normalized here while the
 * original suffix is still present.
 *
 * SIBILANT RULE (see SIBILANT_ES_RE): '-es' is only a plural SUFFIX after a
 * sibilant — box→boxes, dish→dishes, church→churches, glass→glasses. A word
 * that already ends in '-e' just takes '-s' (face→faces, tree→trees,
 * lighthouse→lighthouses), so stripping a blanket two characters there ate a
 * real letter and produced a non-word: 'faces'→'fac', 'trees'→'tre',
 * 'lighthouses'→'lighthous'. That was not cosmetic. Those stems are what the
 * auto-fill search term and the semantic lexicon key are BOTH derived from, so
 * a "Lighthouses" challenge searched the exact tag 'lighthous' (no such tag —
 * zero candidates, fell back to the whole library) AND missed the lexicon,
 * which has 'lighthouse' but no 'lighthous'. Both failures disappear with the
 * correct stem.
 */
const stem = (word: string): string => {
    if (typeof word !== 'string' || word.length < 4) return word || '';
    const w = word;
    if (/^.{3,}(?:ing|ed)$/.test(w)) return stemInflectedVerb(w);
    // length > 4, not > 5: at 5 this rule was skipped entirely and the word fell
    // through to the '-es' branch, so "skies" stemmed to "ski" (and, once the
    // sibilant rule landed, "skie") — never "sky". A "Dramatic Skies" challenge
    // therefore could not match a "Sky" label at all. Every 5-letter '-ies' word
    // is a y-plural (skies, flies, cries, tries, spies); the '-ie' + s words that
    // this rule genuinely mis-stems (movies, cookies) are all 6+ and were already
    // mis-stemmed before, so widening to 5 adds no new failure.
    if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
    if (w.length > 4 && w.endsWith('es')) {
        // Drop the whole '-es' only when what precedes it is a sibilant, i.e.
        // the base could not have taken a bare '-s'. Otherwise the base ends
        // in '-e' and only the '-s' is inflection. Known exceptions are listed below.
        const base = w.slice(0, -2);
        return IRREGULAR_ES_BASES.has(base) || SIBILANT_ES_RE.test(base) ? base : w.slice(0, -1);
    }
    if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
    return w;
};

export { stem };
