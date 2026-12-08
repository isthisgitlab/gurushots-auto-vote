/**
 * Integration cover for the tag-resolution retry inside
 * fetchCandidatesForChallenge — the path that keeps a "Stairs" challenge
 * from being filled with a yoga photo.
 *
 * Lives in its own file because it needs the REAL shipped lexicon, and making
 * the lexicon available inside the large autoFill.test.ts would change the
 * semantic tier under tests written without it.
 */

jest.mock('../../src/ts/core/services/semantic/lexicon', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/services/semantic/lexicon')>(
        '../../src/ts/core/services/semantic/lexicon',
    ),
}));

// See tests/services/tagResolver.test.ts — tests/setup.ts mocks `fs`, so the
// loader must go through the real one or every semantic check passes vacuously.
jest.mock('../../src/ts/core/services/semantic/assets', () => {
    const realFs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const realPath = jest.requireActual<typeof import('node:path')>('node:path');
    const assetPath = realPath.join(__dirname, '..', '..', 'src', 'assets', 'semantic-vectors.json');
    let cached: unknown;
    return {
        __esModule: true,
        ASSET_NAME: 'semantic-vectors.json',
        loadLexiconAsset: jest.fn(async () => {
            if (cached === undefined) cached = JSON.parse(realFs.readFileSync(assetPath, 'utf8'));
            return cached;
        }),
        __resetForTests: () => {},
    };
});

const { fetchCandidatesForChallenge, __resetMemberIdCache } =
    require('../../src/ts/core/services/autoFill') as typeof autoFillModule;
import lexiconModule = require('../../src/ts/core/services/semantic/lexicon');
const lexicon = jest.mocked(lexiconModule);
import assetsModule = require('../../src/ts/core/services/semantic/assets');
const assets = jest.mocked(assetsModule);
import type * as autoFillModule from '../../src/ts/core/services/autoFill';
import type * as submissionsModule from '../../src/ts/core/api/submissions';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import type { FillLogger } from '../../src/ts/core/types/autoFill';
import { invalid } from '../helpers/invalid';

// getEligiblePhotos' options bag (its third, defaulted parameter).
type EligibleOptions = NonNullable<Parameters<typeof submissionsModule.getEligiblePhotos>[2]>;

const allowed = (id: string, labels: string[]) => ({ id, labels, permission: { allowed: true, message: null } });

// The real library: staircase photos exist, but only under the tag "staircase".
const LIBRARY = [
    allowed('stairs_1', ['Staircase', 'Handrail', 'Architecture']),
    allowed('stairs_2', ['Staircase', 'Building']),
    allowed('yoga_1', ['Yoga', 'Fitness', 'Person', 'Outdoors']),
    allowed('misc_1', ['Misc']),
];

// Mirrors the live endpoint: `search` is an EXACT tag match, not a text search.
const makeGetEligiblePhotos = (library = LIBRARY) =>
    jest.fn(async (_challengeId: string | number, _token: string, options: EligibleOptions = {}) => {
        const search = typeof options.search === 'string' ? options.search.trim().toLowerCase() : '';
        if (search === '') return library;
        return library.filter((p) => p.labels.some((l) => l.toLowerCase() === search));
    });

const makeLogger = () => {
    const category = { info: jest.fn(), warning: jest.fn(), debug: jest.fn(), error: jest.fn(), success: jest.fn() };
    return {
        logger: invalid<FillLogger>({
            withCategory: () => category,
            challengeTag: (c: Challenge) => `[Challenge ${c.id}]`,
        }),
        category,
    };
};

const STAIRS = invalid<Challenge>({ id: 'c-stairs', title: 'Stairs', url: 'stairs38' });

describe('fetchCandidatesForChallenge — tag resolution', () => {
    beforeEach(() => __resetMemberIdCache());
    afterEach(() => {
        jest.restoreAllMocks();
        lexicon.__resetForTests();
    });

    test.each([
        ['Summer', 'Winter'],
        ['Winter', 'Summer'],
        ['Indoor', 'Outdoor'],
        ['Outdoor', 'Indoor'],
        ['Cat', 'Dog'],
        ['Dog', 'Cat'],
        ['Sunrise', 'Sunset'],
        ['Sunset', 'Sunrise'],
        ['Spring', 'Autumn'],
        ['Autumn', 'Spring'],
        ['Red', 'Blue'],
        ['Blue', 'Red'],
        ['Male', 'Female'],
        ['Female', 'Male'],
        ['Piano', 'Guitar'],
        ['Basketball', 'Football'],
        ['Black', 'White'],
    ])('%s does not accept the contrasting label %s', async (subject, label) => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [allowed('weak', [label])] : [allowed('strong', [subject])],
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'contrast', title: subject }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
            },
        );
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(true);
        expect(result.map((photo) => photo.id)).toEqual(expect.arrayContaining(['weak', 'strong']));
    });

    test.each([
        ['Fox', 'Fox'],
        ['Red Panda', 'Fox'],
    ])('partial labels %s and %s cannot establish the complete subject', async (first, second) => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [allowed('weak', [first, second])] : [allowed('strong', ['Red Fox'])],
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'fox', title: 'Red Fox' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
            },
        );
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(true);
        expect(result.map((photo) => photo.id)).toEqual(expect.arrayContaining(['weak', 'strong']));
    });

    test('an excluded strong photo cannot qualify an eligible weak photo', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [allowed('excluded', ['Flight']), allowed('weak', ['Portrait'])] : [],
        );
        await fetchCandidatesForChallenge(
            invalid({ id: 'flight', title: 'Flight' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
                excludeIds: new Set(['excluded']),
            },
        );
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(true);
    });

    test('a subject label cannot override the challenge description’s exclusion', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [allowed('with-person', ['Cat', 'Person'])] : [allowed('cat', ['Cat'])],
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'cat', title: 'Cats', welcome_message: 'Show photos of cats, no people.' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger().logger },
        );
        expect(result.map((photo) => photo.id)).toEqual(['cat', 'with-person']);
    });

    test.each([{ labels: ['Red Fox'] }, { labels: ['Fox', 'Red'] }])(
        'exact labels $labels qualify without semantic vectors',
        async ({ labels }) => {
            lexicon.__resetForTests();
            assets.loadLexiconAsset.mockResolvedValueOnce(null);
            jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
            const getEligiblePhotos = jest.fn(
                async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                    options.search ? [allowed('strong', labels)] : [],
            );
            const result = await fetchCandidatesForChallenge(
                invalid({ id: 'fox', title: 'Red Fox' }),
                'tok',
                {},
                {
                    getEligiblePhotos,
                    logger: makeLogger().logger,
                },
            );
            expect(result.map((photo) => photo.id)).toEqual(['strong']);
            expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(false);
            lexicon.__resetForTests();
        },
    );

    test.each([
        ['Facing the Camera', 'Share photos where the subject is looking at the camera.', 'Portrait'],
        ['Warm Colors', 'Share photos with dominant shades of red, orange, and yellow.', 'Red'],
    ])('%s cues alone do not stop the search', async (title, welcome_message, label) => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [allowed('cue', [label])] : [allowed('other', ['Person'])],
        );
        await fetchCandidatesForChallenge(
            invalid({
                id: 'visual',
                title,
                welcome_message,
            }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger().logger },
        );
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(true);
    });

    test.each(['empty', 'failed', 'malformed'])(
        'a previously %s query may be retried with the remaining budget',
        async (first) => {
            jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
            const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
            let searches = 0;
            const getEligiblePhotos = jest.fn(
                async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                    if (options.search === 'flight') {
                        searches++;
                        clock.mockReturnValue(1000);
                        if (searches > 1) return [allowed('strong', ['Flight']), allowed('strong', ['Flight'])];
                        if (first === 'failed') throw new Error('search unavailable');
                        if (first === 'malformed') {
                            return [
                                invalid<ReturnType<typeof allowed>>(null),
                                invalid<ReturnType<typeof allowed>>({}),
                                invalid<ReturnType<typeof allowed>>({ id: null }),
                            ];
                        }
                    }
                    return [];
                },
            );
            const result = await fetchCandidatesForChallenge(
                invalid({ id: 'flight', title: 'Flight' }),
                'tok',
                {},
                {
                    getEligiblePhotos,
                    logger: makeLogger().logger,
                    searchTagAutocomplete: jest.fn(async () => ['flight']),
                    getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
                },
            );
            const calls = getEligiblePhotos.mock.calls.filter(([, , options]) => options?.search === 'flight');
            expect(calls).toHaveLength(2);
            expect(calls[1][2]?.budgetMs).toBe(7000);
            expect(result.map((photo) => photo.id)).toEqual(['strong']);
        },
    );

    test('skips successful repeated tags before the resolver cap', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['flight one', 'flight two']);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search === 'flight fresh') return [allowed('strong', ['Flight'])];
                if (options.search) return [allowed('weak', ['Portrait'])];
                return [];
            },
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'flight', title: 'Flight' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
                searchTagAutocomplete: jest.fn(async () => ['flight', 'flight one', 'flight two', 'flight fresh']),
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => options?.search === 'flight fresh')).toBe(true);
        expect(result.map((photo) => photo.id)).toEqual(expect.arrayContaining(['weak', 'strong']));
    });

    test('backs off when a probe returns only already searched tags', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search === 'flight fresh') return [allowed('fresh', ['Flight'])];
                return options.search ? [allowed('weak', ['Portrait'])] : [];
            },
        );
        const searchTagAutocomplete = jest.fn(async (_token: string, term: string) =>
            term === 'flight' ? ['flight'] : ['flight fresh'],
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'flight', title: 'Flight' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
                searchTagAutocomplete,
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );
        expect(searchTagAutocomplete.mock.calls.map(([, term]) => term)).toEqual(['flight', 'fligh']);
        expect(result.map((photo) => photo.id)).toEqual(['weak', 'fresh']);
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(false);
    });

    test.each([
        ['Bridge over Water', true],
        ['Pink In Nature', true],
        ['Bridge over Water', false],
        ['Pink In Nature', false],
    ] as const)('finds an exact label for %s with autocomplete available: %s', async (title, hasAutocomplete) => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = makeGetEligiblePhotos([allowed('exact', [title]), allowed('misc', ['Misc'])]);
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'exact', title }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
                ...(hasAutocomplete
                    ? {
                          searchTagAutocomplete: jest.fn(async () => [title]),
                          getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
                      }
                    : {}),
            },
        );
        expect(result.map((photo) => photo.id)).toEqual(hasAutocomplete ? ['exact'] : ['exact', 'misc']);
        const searches = getEligiblePhotos.mock.calls.map(([, , options]) => options?.search);
        expect(searches.includes(title)).toBe(hasAutocomplete);
        expect(searches.includes(undefined)).toBe(!hasAutocomplete);
    });

    test('a guitar hit does not hide a grand piano in the library', async () => {
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [allowed('guitar', ['Guitar'])] : [allowed('piano', ['Grand Piano'])],
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'piano', title: 'Piano' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
            },
        );
        expect(result.map((photo) => photo.id)).toEqual(['piano', 'guitar']);
    });

    test.each([
        { raw: 'weak', related: 'strong', expected: ['Portrait', 'Flight'], permitted: true },
        { raw: 'strong', related: 'weak', expected: ['Flight', 'Portrait'], permitted: true },
        { raw: 'blocked', related: 'strong', expected: ['Flight'], permitted: false },
        { raw: 'weak', related: 'blocked', expected: ['Flight'], permitted: false },
        { raw: 'missing', related: 'strong', expected: ['Flight'], permitted: true },
        { raw: 'strong', related: 'missing', expected: ['Flight'], permitted: true },
        { raw: 'strong', related: 'unlabeled', expected: ['Flight'], permitted: true },
        { raw: 'unlabeled', related: 'strong', expected: ['Flight'], permitted: true },
        { raw: 'strong', related: 'empty', expected: ['Flight'], permitted: true },
    ] as const)(
        'deduplicates conflicting snapshots before deciding to stop: $raw and $related',
        async ({ raw, related, expected, permitted }) => {
            jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['airfield']);
            const snapshots = {
                weak: allowed('duplicate', ['Portrait']),
                strong: allowed('duplicate', ['Flight']),
                blocked: { ...allowed('duplicate', ['Flight']), permission: { allowed: false, message: 'blocked' } },
                missing: { id: 'duplicate', labels: ['Portrait'] },
                unlabeled: { id: 'duplicate', permission: { allowed: true, message: null } },
                empty: allowed('duplicate', []),
            };
            const getEligiblePhotos = jest.fn(
                async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                    options.search === 'flight'
                        ? [snapshots[raw]]
                        : options.search === 'airfield'
                          ? [snapshots[related]]
                          : [],
            );
            const result = await fetchCandidatesForChallenge(
                invalid({ id: 'flight', title: 'Flight' }),
                'tok',
                {},
                {
                    getEligiblePhotos,
                    logger: makeLogger().logger,
                },
            );
            expect(result).toHaveLength(1);
            expect(result[0].permission?.allowed).toBe(permitted);
            expect(result[0].labels).toEqual(expected);
            expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(!permitted);
        },
    );

    test('keeps the stronger unfiltered snapshot over a weak themed duplicate', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [allowed('duplicate', ['Portrait'])] : [allowed('duplicate', ['Flight'])],
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'flight', title: 'Flight' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
            },
        );
        expect(result).toEqual([allowed('duplicate', ['Flight', 'Portrait'])]);
    });

    test('keeps related labels from a duplicate for semantic ranking', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['grand piano']);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (!options.search) return [allowed('duplicate', ['Portrait'])];
                return options.search === 'grand piano' ? [allowed('duplicate', ['Grand Piano'])] : [];
            },
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'piano', title: 'Piano' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger().logger },
        );
        expect(result).toEqual([allowed('duplicate', ['Portrait', 'Grand Piano'])]);
    });

    test.each([
        { source: 'title', mustIncludeTags: [], resolves: false },
        { source: 'explicit tags', mustIncludeTags: ['flight'], resolves: true },
    ])(
        'resolution for $source after the themed budget is exhausted is $resolves',
        async ({ mustIncludeTags, resolves }) => {
            jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
            const clock = jest.spyOn(Date, 'now').mockReturnValue(0);
            const getEligiblePhotos = jest.fn(
                async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                    if (options.search === 'flight deck') return [allowed('resolved', ['Flight'])];
                    if (options.search) clock.mockReturnValue(7000);
                    return options.search ? [] : [allowed('library', ['Flight'])];
                },
            );
            const getCurrentMemberProfile = jest.fn(async () => ({ id: 'member-hash', userName: 'guru' }));
            const searchTagAutocomplete = jest.fn(async () => ['flight deck']);
            const result = await fetchCandidatesForChallenge(
                invalid({ id: 'flight', title: 'Flight' }),
                'tok',
                { mustIncludeTags },
                {
                    getEligiblePhotos,
                    logger: makeLogger().logger,
                    getCurrentMemberProfile,
                    searchTagAutocomplete,
                },
            );
            expect(getCurrentMemberProfile).toHaveBeenCalledTimes(Number(resolves));
            expect(searchTagAutocomplete).toHaveBeenCalledTimes(Number(resolves));
            expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(!resolves);
            expect(result.map((photo) => photo.id)).toEqual([resolves ? 'resolved' : 'library']);
        },
    );

    test.each([false, true])('preserves explicit denials on a tag retry with a fresh hit: %s', async (freshHit) => {
        const denied = {
            ...allowed('duplicate', ['Flight']),
            permission: { allowed: false, message: 'blocked' },
        };
        const prior = { ...denied, id: 'prior' };
        const fresh = allowed('fresh', ['Flight Deck']);
        const library = allowed('library', ['Portrait']);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search === 'flight') return [denied, prior];
                if (options.search === 'flight deck') {
                    return [...(freshHit ? [fresh] : []), allowed('duplicate', ['Flight Deck'])];
                }
                return [library];
            },
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'flight', title: 'Flight' }),
            'tok',
            { shouldIncludeTags: ['flight'] },
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
                searchTagAutocomplete: jest.fn(async () => ['flight deck']),
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );
        expect(getEligiblePhotos.mock.calls.map(([, , options]) => options?.search)).toEqual(
            freshHit ? ['flight', 'flight deck'] : ['flight', 'flight deck', undefined],
        );
        expect(result).toEqual(freshHit ? [fresh, denied] : [library, denied, prior]);
    });

    test('weak related and resolved hits reach the vote-ordered library walk', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['airfield']);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search === 'airfield') return [allowed('related', ['Portrait'])];
                if (options.search === 'flight deck') return [allowed('resolved', ['Furniture'])];
                return options.search ? [] : [allowed('library', ['Flight'])];
            },
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'flight', title: 'Flight' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
                searchTagAutocomplete: jest.fn(async () => ['flight deck']),
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );
        expect(getEligiblePhotos.mock.calls.map(([, , options]) => options?.search)).toEqual([
            'flight',
            'airfield',
            'flight deck',
            undefined,
        ]);
        expect(result.map((photo) => photo.id)).toEqual(['library', 'related', 'resolved']);
    });

    test('continues past weak title results to a stronger related photo', async () => {
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search === 'flight') return [allowed('weak', ['Portrait'])];
                if (options.search === 'flight deck') return [allowed('strong', ['Flight'])];
                if (options.search === 'airfield')
                    return [allowed('weak', ['Portrait']), allowed('related', ['Plane'])];
                return [];
            },
        );
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['airfield']);
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'flight', title: 'Flight' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger: makeLogger().logger,
                searchTagAutocomplete: jest.fn(async () => ['flight deck']),
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => options?.search === 'flight deck')).toBe(true);
        expect(result.map((photo) => photo.id)).toEqual(['weak', 'related', 'strong']);
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => !options?.search)).toBe(false);
    });

    test('resolves "stair" to the library tag "staircase" and returns on-theme photos', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getEligiblePhotos = makeGetEligiblePhotos();
        const { logger } = makeLogger();
        const result = await fetchCandidatesForChallenge(
            STAIRS,
            'tok',
            {},
            {
                getEligiblePhotos,
                logger,
                searchTagAutocomplete: jest.fn(async (_t, term) => (term === 'stair' ? ['staircase'] : [])),
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );

        expect(result.map((p) => p.id)).toEqual(expect.arrayContaining(['stairs_1', 'stairs_2']));
        const unfilteredCalls = getEligiblePhotos.mock.calls.filter(([, , opts]) => !opts || !opts.search);
        expect(unfilteredCalls).toHaveLength(1);
    });

    test('without resolution deps it still finds related tags in the library', async () => {
        const getEligiblePhotos = makeGetEligiblePhotos();
        const { logger, category } = makeLogger();
        const result = await fetchCandidatesForChallenge(STAIRS, 'tok', {}, { getEligiblePhotos, logger });

        expect(result.map((p) => p.id)).toEqual(expect.arrayContaining(['stairs_1', 'stairs_2']));
        expect(getEligiblePhotos).toHaveBeenCalledWith(
            'c-stairs',
            'tok',
            expect.objectContaining({ search: 'staircase', paginate: true }),
        );
        expect(category.warning).toHaveBeenCalledWith(
            expect.stringContaining('Checking your photo library alongside the tag results.'),
            null,
        );
    });

    test('finds an older plane photo for a Flight challenge outside authored concepts', async () => {
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search === 'plane') return [allowed('plane', ['Plane'])];
                if (!options.search) return [allowed('portrait', ['Portrait'])];
                return [];
            },
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'c-flight', title: 'Flight' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger().logger },
        );
        expect(result.map((photo) => photo.id)).toEqual(['portrait', 'plane']);
        expect(getEligiblePhotos.mock.calls.filter(([, , options]) => !options!.search)).toHaveLength(1);
    });

    test('keeps both authored and generic subjects for a mixed title', async () => {
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search === 'history') return [allowed('history', ['History'])];
                if (options.search === 'plane') return [allowed('plane', ['Plane'])];
                return [];
            },
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'c-mixed', title: 'History vs Flight' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger().logger },
        );
        expect(result.map((photo) => photo.id)).toEqual(['history', 'plane']);
    });

    test('still falls back — loudly — when a real theme resolves to no tag', async () => {
        const getEligiblePhotos = makeGetEligiblePhotos();
        const { logger, category } = makeLogger();
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'c-zeppelin', title: 'Zeppelins' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger,
                searchTagAutocomplete: jest.fn(async () => []),
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );
        expect(result).toEqual(LIBRARY);
        expect(category.warning).toHaveBeenCalledWith(expect.stringContaining('tag search found nothing'), null);
    });

    test('a resolved tag whose only hit is swapped out still falls back to the library', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const { logger, category } = makeLogger();
        // Every themed search — raw terms and the resolved tag alike — surfaces
        // only the swapped-out photo; the unfiltered walk returns the library.
        const swapped = allowed('swapped', ['Staircase']);
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) =>
                options.search ? [swapped] : LIBRARY,
        );
        const result = await fetchCandidatesForChallenge(
            STAIRS,
            'tok',
            {},
            {
                getEligiblePhotos,
                logger,
                excludeIds: new Set(['swapped']),
                searchTagAutocomplete: jest.fn(async (_t, term) => (term === 'stair' ? ['staircase'] : [])),
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );

        // The resolved-tag search ran but its hit counts as empty, so the
        // 'resolved theme' success line never fires and the walk answers.
        expect(getEligiblePhotos).toHaveBeenCalledWith(
            'c-stairs',
            'tok',
            expect.objectContaining({ search: 'staircase' }),
        );
        expect(category.info).not.toHaveBeenCalledWith(expect.stringContaining('resolved theme'), null);
        expect(category.warning).toHaveBeenCalledWith(expect.stringContaining('tag search found nothing'), null);
        // Walk-first merge: the walk's photos lead, the swapped themed hit trails.
        expect(result.map((p) => p.id)).toEqual(['stairs_1', 'stairs_2', 'yoga_1', 'misc_1', 'swapped']);
    });

    test('logs how the theme was read, with the description it was read from', async () => {
        const { logger, category } = makeLogger();
        await fetchCandidatesForChallenge(
            invalid({
                id: 'c-roads',
                title: 'Roads to Anywhere',
                welcome_message: '<b>Show photos</b> of the different kinds of   roads.',
            }),
            'tok',
            {},
            { getEligiblePhotos: makeGetEligiblePhotos(), logger },
        );
        expect(category.info).toHaveBeenCalledWith(
            expect.stringContaining(
                'has the subject "road" (its description repeats it). Description: "Show photos of the different kinds of roads."',
            ),
            null,
        );
        await fetchCandidatesForChallenge(
            invalid({ id: 'c-bare', title: 'Anywhere' }),
            'tok',
            {},
            {
                getEligiblePhotos: makeGetEligiblePhotos(),
                logger,
            },
        );
        expect(category.info).toHaveBeenCalledWith(
            expect.stringContaining(
                'has no subject its description confirms, so its title is searched head-noun first. Description: ""',
            ),
            null,
        );
    });

    test('a letter challenge logs its letter rule, not the head-noun search', async () => {
        const { logger, category } = makeLogger();
        await fetchCandidatesForChallenge(
            invalid({ id: 'c-letter', title: 'Begins With L' }),
            'tok',
            {},
            { getEligiblePhotos: makeGetEligiblePhotos(), logger },
        );
        expect(category.info).toHaveBeenCalledWith(
            expect.stringContaining(
                'is a letter challenge ("L"), so only photos with a label starting with "L" are considered ' +
                    '(the whole library if none has one)',
            ),
            null,
        );
    });

    test('a letter challenge that still names a subject says so in its theme line', async () => {
        const { logger, category } = makeLogger();
        await fetchCandidatesForChallenge(
            invalid({ id: 'c-apple', title: 'A is for Apple' }),
            'tok',
            {},
            { getEligiblePhotos: makeGetEligiblePhotos(), logger },
        );
        expect(category.info).toHaveBeenCalledWith(
            expect.stringContaining(
                'is a letter challenge ("A"), so only photos with a label starting with "A" are considered ' +
                    '(the whole library if none has one); its subject is "apple"',
            ),
            null,
        );
    });

    test('logs a long description in full, without truncating it', async () => {
        const { logger, category } = makeLogger();
        const sentence = 'Show photos of the different kinds of roads.';
        const tail = 'The challenge is an open theme.';
        const body = Array.from({ length: 12 }, () => sentence).join('   ');
        const stripped = `${Array.from({ length: 12 }, () => sentence).join(' ')} ${tail}`;
        expect(stripped.length).toBeGreaterThan(400);
        await fetchCandidatesForChallenge(
            invalid({
                id: 'c-long',
                title: 'Roads to Anywhere',
                welcome_message: `<b>${body}</b> <i>${tail}</i>`,
            }),
            'tok',
            {},
            { getEligiblePhotos: makeGetEligiblePhotos(), logger },
        );
        expect(category.info).toHaveBeenCalledWith(expect.stringContaining(`Description: "${stripped}"`), null);
    });

    test('a description that is a long run of opening brackets is logged cut short, in linear time', async () => {
        const { logger, category } = makeLogger();
        const started = Date.now();
        await fetchCandidatesForChallenge(
            invalid({ id: 'c-brackets', title: 'Roads to Anywhere', welcome_message: '<'.repeat(100_000) }),
            'tok',
            {},
            { getEligiblePhotos: makeGetEligiblePhotos(), logger },
        );
        // A quadratic scan of 100k characters takes minutes; the bound only has to survive a loaded CI run.
        expect(Date.now() - started).toBeLessThan(10_000);
        const line = category.info.mock.calls
            .map(([message]) => String(message))
            .find((m) => m.includes('Description: "'));
        expect(line!.length).toBeLessThan(5000);
    });

    test('a description exclusion is named in the theme line', async () => {
        // 136550's wording: the concepts come from the fixed word lists, and the
        // line never quotes matched description text.
        const { logger, category } = makeLogger();
        await fetchCandidatesForChallenge(
            invalid({
                id: 'c-still',
                title: 'Beauty of Still Life',
                welcome_message:
                    'Remember: no living or moving objects, so people and animals will be considered ' +
                    'off-topic for this challenge.',
            }),
            'tok',
            {},
            { getEligiblePhotos: makeGetEligiblePhotos(), logger },
        );
        expect(category.info).toHaveBeenCalledWith(
            expect.stringContaining('its description rules out people, animals'),
            null,
        );
    });

    test('a contest-cadence title reads as an open theme and says so', async () => {
        // "week" is a stopword, so "Guru of The Week" yields no search term at
        // all — a different case from a theme that was searched and missed, and
        // it gets its own message rather than claiming a search happened.
        const getEligiblePhotos = makeGetEligiblePhotos();
        const { logger, category } = makeLogger();
        const searchTagAutocomplete = jest.fn(async () => ['staircase']);
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'c-meta', title: 'Guru of The Week' }),
            'tok',
            {},
            {
                getEligiblePhotos,
                logger,
                searchTagAutocomplete,
                getCurrentMemberProfile: jest.fn(async () => ({ id: 'member-hash', userName: 'guru' })),
            },
        );
        expect(result).toEqual(LIBRARY);
        expect(category.info).toHaveBeenCalledWith(expect.stringContaining('reads as an open theme'), null);
        expect(category.warning).not.toHaveBeenCalled();
        // Nothing to resolve means no lookup is attempted at all.
        expect(searchTagAutocomplete).not.toHaveBeenCalled();
    });

    test('a compound search term is also searched under its two derived spellings', async () => {
        // "close-up" rides with "close up" and "closeup" on the raw-terms
        // search, so a library that spells the subject differently is still
        // found; the exact-match stub answers only the hyphenless forms.
        const searched: string[] = [];
        const getEligiblePhotos = jest.fn(
            async (_id: string | number, _token: string, options: EligibleOptions = {}) => {
                if (options.search) {
                    searched.push(options.search);
                    return options.search === 'closeup' || options.search === 'close up'
                        ? [allowed('closeup_1', ['Closeup'])]
                        : [];
                }
                return [allowed('misc_1', ['Misc'])];
            },
        );
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'c-closeup', title: 'Close Up', url: 'close-up' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger().logger },
        );
        expect(searched).toEqual(expect.arrayContaining(['close-up', 'close up', 'closeup']));
        expect(result.map((p) => p.id)).toContain('closeup_1');
    });

    test('a negated title never searches its subject and explains the full-library fetch', async () => {
        // "No Humans" searching "human" would fetch exactly the forbidden photos.
        const getEligiblePhotos = makeGetEligiblePhotos();
        const { logger, category } = makeLogger();
        const result = await fetchCandidatesForChallenge(
            invalid({ id: 'c-nohumans', title: 'No Humans', url: 'no-humans' }),
            'tok',
            {},
            { getEligiblePhotos, logger },
        );
        expect(result).toEqual(LIBRARY);
        expect(getEligiblePhotos).toHaveBeenCalledTimes(1);
        expect(getEligiblePhotos.mock.calls[0][2]?.search).toBeUndefined();
        expect(category.info).toHaveBeenCalledWith(
            expect.stringContaining('only names what to leave out (human)'),
            null,
        );
        expect(category.warning).not.toHaveBeenCalledWith(expect.stringContaining('no searchable theme'), null);
    });

    test('a failing identity lookup still allows related-tag search', async () => {
        const getEligiblePhotos = makeGetEligiblePhotos();
        const { logger } = makeLogger();
        const searchTagAutocomplete = jest.fn(async () => ['staircase']);
        const result = await fetchCandidatesForChallenge(
            STAIRS,
            'tok',
            {},
            {
                getEligiblePhotos,
                logger,
                searchTagAutocomplete,
                getCurrentMemberProfile: jest.fn(async () => null),
            },
        );
        expect(result.map((p) => p.id)).toEqual(expect.arrayContaining(['stairs_1', 'stairs_2']));
        // No identity means no lookup is even attempted.
        expect(searchTagAutocomplete).not.toHaveBeenCalled();
    });

    test('a failing identity lookup falls back when related tags also miss', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getCurrentMemberProfile = jest.fn(async () => null);
        const searchTagAutocomplete = jest.fn(async () => ['staircase']);
        const result = await fetchCandidatesForChallenge(
            STAIRS,
            'tok',
            {},
            {
                getEligiblePhotos: makeGetEligiblePhotos(),
                logger: makeLogger().logger,
                getCurrentMemberProfile,
                searchTagAutocomplete,
            },
        );
        expect(result).toEqual(LIBRARY);
        expect(getCurrentMemberProfile).toHaveBeenCalledTimes(1);
        expect(searchTagAutocomplete).not.toHaveBeenCalled();
    });

    test('the identity lookup is made once and reused across challenges', async () => {
        jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue([]);
        const getCurrentMemberProfile = jest.fn(async () => ({ id: 'member-hash', userName: 'guru' }));
        const searchTagAutocomplete = jest.fn(async (_t, term) => (term === 'stair' ? ['staircase'] : []));
        const { logger } = makeLogger();
        const deps = {
            getEligiblePhotos: makeGetEligiblePhotos(),
            logger,
            searchTagAutocomplete,
            getCurrentMemberProfile,
        };

        await fetchCandidatesForChallenge(STAIRS, 'tok', {}, deps);
        await fetchCandidatesForChallenge({ ...STAIRS, id: 'c-stairs-2' }, 'tok', {}, deps);

        // A fill pass touches every active challenge; re-reading identity on each
        // one would be pure latency for an answer that cannot change.
        expect(getCurrentMemberProfile).toHaveBeenCalledTimes(1);
    });
});
