/**
 * Photo picker — the challenge-side word lists: lexical keywords, the pooled
 * semantic theme, the image model's subject words, and the server-side search
 * terms auto-fill narrows the library with.
 */

import { MIN_USER_TAG_STEM_LENGTH, stem, rawTokenise, tokenise } from './stemming';
import {
    abstractTitleWords,
    withoutAbstract,
    titleSubject,
    NEGATION_MARKER_STEMS,
    parseNegation,
    dropNegated,
    ANIMAL_LABEL_STEMS,
    PEOPLE_LABEL_STEMS,
    descriptionExclusions,
    detectLetterPrefix,
    readChallengeLetter,
    withoutLetterPhrases,
    withoutDescriptionLetterPhrases,
    readChallengeTheme,
    isParticiple,
} from './title';

import type { ChallengeText, ExcludedConceptName, IgnoreWords, TagOptions } from '../../types/photoPicker';

// Keyword count is bounded for the same reason the per-photo stem count is (see
// MAX_STEMS_PER_PHOTO): these keywords are the inner loop of every scorePhoto
// call AND become the vecCache key in semantic/index.ts, whose MAX_CACHE bounds
// the number of entries but not the size of one. A challenge's real subject is a
// few nouns; a welcome_message can be arbitrarily long prose.
const MAX_CHALLENGE_KEYWORDS = 48;

// Letter phrases are stripped only on a letter challenge; every other title
// keeps its text exactly as it was.
const stripIfLetter = (letter: string | null, text: string | null | undefined): string | null | undefined =>
    letter === null ? text : withoutLetterPhrases(text);

/**
 * The stems a letter challenge's title still names after its letter phrases are
 * stripped — null when the title is not a letter challenge. Empty means the
 * letter is the ONLY subject: the whole negation-adjusted title reduces to
 * nothing. This is the spend gate for the uncertain-submission record (the
 * autoFill pipeline): only then does a matching letter label count as subject
 * evidence, so automatic Boost/Turbo may spend on it. 'The Letter "S"' leaves
 * nothing; 'Color Hunt: The Letter S' leaves ["color", "hunt"]; a non-letter
 * title is null and keeps the stricter evidence rules.
 */
const letterTitleLeftovers = (
    challenge: ChallengeText | null | undefined,
    ignoreWords: IgnoreWords,
): string[] | null => {
    const letter = detectLetterPrefix(challenge?.title);
    if (letter === null) return null;
    const negation = parseNegation(challenge?.title, ignoreWords);
    const positiveTitle = negation.active ? negation.positiveTitle : challenge?.title;
    return tokenise(stripIfLetter(letter, positiveTitle), { ignoreWords, compounds: 'replace' });
};

// The label stems each description concept catches, keyed by its noun.
const CONCEPT_LABEL_STEMS: Record<ExcludedConceptName, ReadonlySet<string>> = {
    people: PEOPLE_LABEL_STEMS,
    animals: ANIMAL_LABEL_STEMS,
};

// A description's exclusion words stop counting as keywords (the 136550 body
// naming "people" and "animals" would otherwise score People- and
// Animal-labelled photos UP for a challenge that rules them off-topic).
// Title-negation keywords are untouched: dropNegated alone still handles those.
const dropDescribedConcepts = (keywords: string[], described: ExcludedConceptName[]): string[] => {
    if (described.length === 0) return keywords;
    const excluded = new Set<string>();
    for (const noun of described) {
        excluded.add(noun);
        for (const labelStem of CONCEPT_LABEL_STEMS[noun]) excluded.add(labelStem);
    }
    return keywords.filter((k) => !excluded.has(k));
};

const buildChallengeKeywords = (
    challenge: ChallengeText | null | undefined,
    ignoreWords: IgnoreWords = null,
): string[] => {
    // An open theme has no subject, and matching its prose ("breathtaking",
    // "Turbo") against photo labels would only rank noise.
    const theme = readChallengeTheme(challenge, ignoreWords);
    if (theme.kind === 'open' || theme.kind === 'three-of-a-kind') return [];
    if (theme.kind === 'seating') return Array.from(new Set(['seat', ...theme.subjects.map(stem)]));
    if (theme.kind === 'eye-contact' || theme.kind === 'warm-palette') return [...theme.subjects];
    // The WHOLE title, series prefix included — unlike buildThemeKeywords, which
    // pools its keywords into one vector and so must drop everything that is not
    // the subject. Here each keyword is matched on its own, so a series word is
    // at worst weak evidence, and keeping it means "Mountains: A Tribute" still
    // scores a mountain photo even though the subject heuristic reads the tail.
    //
    // A negated subject ("No Humans") is removed from all three sources: the url
    // slug and the welcome_message repeat it, and a keyword here ranks photos UP.
    // In a letter challenge ("The Letter S") the letter phrases are not subject
    // text either — in the title or in the description — so both are stripped.
    // The url slug is dropped outright: "the-letter-s" restates the stripped
    // title and can carry nothing else, while the description's other words stay.
    const negation = parseNegation(challenge?.title, ignoreWords);
    const title = negation.active ? negation.positiveTitle : challenge?.title;
    const letter = readChallengeLetter(challenge);
    // Compound mode: adjacent words the model knows ("Close Up") become one
    // term, so "Close Up" stops matching "Closed".
    const opts = { ignoreWords, compounds: 'replace' as const };
    const fromTitle = tokenise(stripIfLetter(letter, title), opts);
    const fromUrl = letter === null ? tokenise(challenge?.url, opts) : [];
    const fromWelcome = tokenise(
        letter === null ? challenge?.welcome_message : withoutDescriptionLetterPhrases(challenge?.welcome_message),
        opts,
    );
    // A title word judged not-the-subject ("fun" in "Balloon Fun") is dropped
    // from every source: the slug and the prose repeat it, and here it would
    // score every photo vision-labelled "Fun" as on theme.
    const abstract = abstractTitleWords(fromTitle);
    const all = dropDescribedConcepts(
        dropNegated([...fromTitle, ...fromUrl, ...fromWelcome], negation),
        descriptionExclusions(challenge, ignoreWords),
    ).filter((s) => !abstract.has(s));
    // title + url first, so if the cap bites it is the long welcome_message prose
    // that gets dropped, never the title — which is where the subject actually is.
    return Array.from(new Set(all)).slice(0, MAX_CHALLENGE_KEYWORDS);
};

/**
 * The challenge's SUBJECT words — url + title only, no welcome_message.
 *
 * FOR THE SEMANTIC TIER ONLY. That tier mean-pools its keywords into a single
 * theme vector, and a welcome_message is prose: the live "Stairs" challenge
 * reads "Stairs are both practical and ornamental... made of wood or stone...
 * with people on them", which contributes thirteen words that are examples of
 * VARIATION, not the subject. Averaging them in drags the theme vector off the
 * subject and toward generic scene description — measured against the shipped
 * lexicon, the similarity between that challenge and the tag "staircase" falls
 * from 0.94 to 0.25, i.e. from a confident match to below the floor. The effect
 * is the challenge-side twin of the label-bag dilution documented in
 * services/semantic/index.ts.
 *
 * The lexical tier keeps using buildChallengeKeywords: there each keyword is
 * matched independently, so extra words can only add weak evidence — they
 * cannot drag a vector around. Only pooling is fragile to them.
 *
 * TITLE FIRST, url only as a fallback. The two normally agree (the slug is the
 * title, slugified), but on a SERIES challenge the slug is recycled and can name
 * the previous run's subject: the live "Color Hunt: Green" ships
 * url="color-hunt-blue1", so pooling url+title put the wrong colour — blue — in
 * the theme for a green challenge. The title is the authored, current field;
 * the slug is a URL that happens to look like words.
 *
 * Returns [] when url+title carry no subject, and deliberately does NOT fall
 * back to the welcome_message. An empty result here is informative: every
 * stopword-surviving word has been stripped, which is what a meta-challenge
 * ("Guru of The Week") looks like. Handing such a challenge the body prose
 * instead would rebuild exactly the diluted vector this function exists to
 * avoid, and would score photos against marketing copy. With [] the semantic
 * tier goes inert and the honest signals — lexical match, then popularity —
 * decide, which is the right answer for a challenge with no visual subject.
 */
const buildThemeKeywords = (challenge: ChallengeText | null | undefined, ignoreWords: IgnoreWords = null): string[] => {
    const theme = readChallengeTheme(challenge, ignoreWords);
    if (theme.kind === 'open' || theme.kind === 'three-of-a-kind') return [];
    if (theme.kind === 'seating') return theme.subjects.slice(0, 3);
    if (theme.kind === 'eye-contact' || theme.kind === 'warm-palette') return [...theme.subjects];
    const opts = { ignoreWords, compounds: 'replace' as const };
    // A negated subject must not become the theme (see parseNegation): pooling
    // "human" for "No Humans" pulls the vector straight at photos of people.
    // A letter phrase is not the subject either: strip it AFTER titleSubject, so
    // a series prefix ("Color Hunt") cannot become the subject when the tail
    // empties out.
    const negation = parseNegation(challenge?.title, ignoreWords);
    const title = negation.active ? negation.positiveTitle : challenge?.title;
    const letter = readChallengeLetter(challenge);
    const subject = titleSubject(title, ignoreWords);
    // Pooling is where an abstract word hurts most — "fun" averaged into
    // "balloon" drags the theme toward parties and laughter — so only the
    // subject words are pooled (see abstractTitleWords).
    const fromTitle = withoutAbstract(dropNegated(tokenise(stripIfLetter(letter, subject), opts), negation));
    if (fromTitle.length > 0) return Array.from(new Set(fromTitle)).slice(0, MAX_CHALLENGE_KEYWORDS);
    // A letter challenge's slug ("the-letter-s") restates the title and cannot
    // be stripped, so with the phrase gone there is no signal left in it either:
    // the theme stays empty and the semantic tier goes inert.
    if (letter !== null) return [];
    // Title said nothing usable — the slug is the only signal left, and with no
    // title to contradict it there is nothing for a stale one to poison.
    const fromUrl = withoutAbstract(dropNegated(tokenise(challenge?.url, opts), negation));
    return Array.from(new Set(fromUrl)).slice(0, MAX_CHALLENGE_KEYWORDS);
};

const buildThemeAlternatives = (
    challenge: ChallengeText | null | undefined,
    ignoreWords: IgnoreWords = null,
): string[][] => {
    const title = challenge?.title;
    const parts = typeof title === 'string' ? title.split(/\s+(?:vs\.?|versus)\s+/i) : [];
    if (parts.length < 2) return [buildThemeKeywords(challenge, ignoreWords)];
    const alternatives = parts
        .map((part) => buildThemeKeywords({ title: part }, ignoreWords))
        .filter((words) => words.length);
    return alternatives.length ? alternatives : [buildThemeKeywords(challenge, ignoreWords)];
};

/**
 * The challenge's subject as readable words, for the image model's prompt:
 * the title subject buildThemeKeywords starts from (series prefix and negated
 * words removed), but unstemmed — "leaves", not "leav". Empty for a title with
 * no visual subject ("Guru of The Week").
 *
 * abstractTitleWords is deliberately NOT applied: the word vectors read some
 * nouns as abstract ("leaves" as the verb), and dropping it turned "Glorious
 * Green Leaves" into "a photo of green". The image model handles a qualifier
 * like "fun" in "balloon fun" fine; it does not handle a missing subject.
 */
const visualSubjectWords = (challenge: ChallengeText | null | undefined, ignoreWords: IgnoreWords = null): string[] => {
    // "10 Hours" is the challenge's length: judging photos against "hours"
    // moved an unrelated clock photo ahead of the ranking's own pick.
    const theme = readChallengeTheme(challenge, ignoreWords);
    if (theme.kind === 'open' || theme.kind === 'three-of-a-kind') return [];
    const negation = parseNegation(challenge?.title, ignoreWords);
    const title = negation.active ? negation.positiveTitle : challenge?.title;
    const negated = new Set(negation.stems);
    // A letter phrase is not a visual subject; strip it after titleSubject, as
    // buildThemeKeywords does.
    const letter = readChallengeLetter(challenge);
    const subject = titleSubject(title, ignoreWords);
    const words = rawTokenise(stripIfLetter(letter, subject), {
        ignoreWords,
        compounds: 'replace',
    }).filter((word) => !negated.has(stem(word)) && !NEGATION_MARKER_STEMS.has(stem(word)));
    return Array.from(new Set(words));
};

// The two mechanical spellings of a compound search term ("close-up" →
// "close up" and "closeup"), or [] for a plain term. Purely derived — no
// spelling is authored anywhere.
const compoundSpellings = (term: string): string[] => {
    if (typeof term !== 'string' || !term.includes('-')) return [];
    return [term.replace(/-/g, ' '), term.replace(/-/g, '')];
};

// Issue at most a few server-side searches per fill: a title rarely has more
// than two or three subject nouns, and tag lists are short. The cap bounds the
// extra requests the union fetch makes.
const SEARCH_TERMS_CAP = 3;

/**
 * Derive the ordered list of server-side `search` terms for a challenge, used
 * by auto-fill to narrow the eligible library to on-theme photos before
 * ranking. Precedence: Must Include Tags → Should Include Tags → challenge
 * title.
 *
 * Tags are taken close to as the user typed them (real words the GuruShots
 * search index can match), only lower-cased/trimmed and length-floored like
 * tokeniseTagList. The title path reuses `tokenise` (stopword-filtered + light
 * stemming), so "Let's See Hats" collapses to ["hat"]. Deduped and capped to
 * SEARCH_TERMS_CAP. Returns [] when nothing usable is derivable (abstract
 * title or open theme, no tags) — the caller then fetches the unfiltered library.
 *
 * @param challenge - challenge object (title optional)
 * @returns ordered, deduped search terms; length <= SEARCH_TERMS_CAP
 */
const buildSearchTerms = (challenge: ChallengeText | null | undefined, opts: TagOptions | null = {}): string[] => {
    const { mustIncludeTags, shouldIncludeTags, ignoreWords = null } = opts || {};
    const fromTags = (tags: readonly string[] | null | undefined): string[] =>
        Array.isArray(tags)
            ? tags
                  .filter((t) => typeof t === 'string')
                  .map((t) => t.trim().toLowerCase())
                  .filter((t) => t.length >= MIN_USER_TAG_STEM_LENGTH)
            : [];

    let terms = fromTags(mustIncludeTags);
    if (terms.length === 0) terms = fromTags(shouldIncludeTags);
    // Letter challenges ("Begins With L") have no usable server-search term — the
    // GuruShots search index can't express "label starts with L" — so skip title
    // tokenisation and leave terms empty; the caller then fetches the full library
    // and the client-side letter filter in pickPhotosForChallenge narrows it. A
    // non-letter title tokenises normally.
    const theme = readChallengeTheme(challenge, ignoreWords);
    if (terms.length === 0 && theme.kind === 'seating') return ['seat', ...theme.subjects].slice(0, SEARCH_TERMS_CAP);
    if (terms.length === 0 && (theme.kind === 'eye-contact' || theme.kind === 'warm-palette'))
        return [...theme.subjects];
    if (
        terms.length === 0 &&
        !readChallengeLetter(challenge) &&
        theme.kind !== 'open' &&
        theme.kind !== 'three-of-a-kind'
    ) {
        // Subject segment only: on a series title the prefix ("Color Hunt") is
        // never a tag, so searching it spends a round-trip to find nothing and
        // burns one of the SEARCH_TERMS_CAP slots the real subject needs.
        //
        // HEAD-NOUN FIRST. An English title puts its subject last and its
        // qualifiers in front — "Epic Lighthouses", "Dramatic Storms", "Melodic
        // Instruments" — so reversing makes the subject the first term tried and
        // the last one the cap would drop. That matters because the cap is small:
        // in title order "Color Hunt: Blue & Orange" would yield [color, hunt, blue]
        // and lose "orange" entirely.
        //
        // Never search a negated subject: "No Humans" searching "human" would
        // fetch exactly the photos the challenge forbids.
        const negation = parseNegation(challenge?.title, ignoreWords);
        const title = negation.active ? negation.positiveTitle : challenge?.title;
        const words = rawTokenise(titleSubject(title, ignoreWords), { ignoreWords, compounds: 'replace' });
        // A participle is a modifier, never the subject: "Leading with Lines" is
        // about lines, "Cats and Dogs Running" is about cats and dogs. Sink them
        // behind the nouns, then read the nouns right-to-left.
        //
        // Last of all go the words that mean an idea rather than a thing:
        // head-noun-first reads "Balloon Fun" as a kind of fun and would
        // search "fun" first. Demoted, not dropped — a library tagged only
        // "fun" still has something to find once the subject misses.
        const abstract = abstractTitleWords(words);
        const participles = words.filter((w) => isParticiple(w) && !abstract.has(w));
        const heads = words.filter((w) => !isParticiple(w) && !abstract.has(w)).reverse();
        const ideas = words.filter((w) => abstract.has(w)).reverse();
        terms = dropNegated([...heads, ...participles, ...ideas].map(stem), negation);
        // The words the description repeats are the subject, so they are tried
        // first: "Roads to Anywhere" reads head-noun-first as "anywhere", but its
        // description asks for roads. The rest keep their order behind them.
        const confirmed = new Set(theme.subjects);
        terms = [...terms.filter((t) => confirmed.has(t)), ...terms.filter((t) => !confirmed.has(t))];
    }
    return Array.from(new Set(terms)).slice(0, SEARCH_TERMS_CAP);
};

export {
    buildChallengeKeywords,
    buildThemeKeywords,
    buildThemeAlternatives,
    visualSubjectWords,
    buildSearchTerms,
    compoundSpellings,
    letterTitleLeftovers,
};
