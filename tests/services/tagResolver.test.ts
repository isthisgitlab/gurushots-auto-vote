/**
 * Tests for services/tagResolver.ts.
 *
 * Runs against the REAL shipped lexicon, not a fixture: the whole point of the
 * validation step is that it rejects plausible-looking noise, and that is only
 * a meaningful assertion against the vectors that actually ship.
 */

import type * as tagResolverModule from '../../src/ts/core/services/tagResolver';
import type { FillLogger } from '../../src/ts/core/types/autoFill';
import { invalid } from '../helpers/invalid';

type TagDeps = Parameters<typeof tagResolverModule.resolveTermsToTags>[2];

// tests/setup.ts mocks `fs` globally, so the loader's own read comes back
// undefined and the lexicon would silently report itself unavailable — which
// would quietly turn every semantic assertion below into a vacuous pass. Load
// the shipped asset through the REAL fs instead, so these tests exercise the
// vectors that actually ship rather than a fixture that agrees with them.
jest.mock('../../src/ts/core/services/semantic/assets', () => {
    const realFs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const realPath = jest.requireActual<typeof import('node:path')>('node:path');
    const assetPath = realPath.join(__dirname, '..', '..', 'src', 'assets', 'semantic-vectors.json');
    let cached: unknown;
    return {
        ASSET_NAME: 'semantic-vectors.json',
        loadLexiconAsset: async () => {
            if (cached === undefined) cached = JSON.parse(realFs.readFileSync(assetPath, 'utf8'));
            return cached;
        },
        __resetForTests: () => {},
    };
});

const { resolveTermsToTags, MAX_RESOLVED_TAGS, isLexicalMatch } =
    require('../../src/ts/core/services/tagResolver') as typeof tagResolverModule;

const makeLogger = () => {
    const category = { info: jest.fn(), warning: jest.fn(), debug: jest.fn(), error: jest.fn(), success: jest.fn() };
    return {
        logger: invalid<FillLogger>({
            withCategory: () => category,
            challengeTag: (c: { id?: string | number }) => `[Challenge ${c.id}]`,
        }),
        category,
    };
};

// An autocomplete stub driven by a term -> tags table, so a test states the
// server's answers directly.
const stubAutocomplete = (table: Record<string, string[]>) =>
    jest.fn(async (_token: string, term: string) => table[term] || []);

const baseDeps = (searchTagAutocomplete: TagDeps['searchTagAutocomplete']) => ({
    token: 'tok',
    memberId: 'member-hash',
    searchTagAutocomplete,
    ...makeLogger(),
});

describe('tagResolver', () => {
    describe('isLexicalMatch', () => {
        test('accepts a tag that is the term modulo stemming', () => {
            expect(isLexicalMatch('faces', 'face')).toBe(true);
            expect(isLexicalMatch('flowers', 'flower')).toBe(true);
        });
        test('rejects a tag that merely shares an opening', () => {
            // A shared prefix is insufficient for lexical validation.
            expect(isLexicalMatch('staircase', 'stair')).toBe(false);
            expect(isLexicalMatch('factory', 'fac')).toBe(false);
            expect(isLexicalMatch('war', 'warm')).toBe(false);
        });
        test('matches inside a multi-word tag', () => {
            expect(isLexicalMatch('flower bouquet', 'bouquet')).toBe(true);
        });
        test('accepts every spelling of a compound term and rejects a bare part', () => {
            // A compound term matches by its stems JOINED, so "close up",
            // "close-up" and "closeup" all read as the term "close-up" — with
            // the lexicon unloaded too, where the compound merge cannot run.
            // "close" and "closes" are bare parts, never the compound.
            expect(isLexicalMatch('close up', 'close-up')).toBe(true);
            expect(isLexicalMatch('close-up', 'close-up')).toBe(true);
            expect(isLexicalMatch('closeup', 'close-up')).toBe(true);
            expect(isLexicalMatch('close-up', 'closeup')).toBe(true);
            expect(isLexicalMatch('close up', 'closeup')).toBe(true);
            expect(isLexicalMatch('close', 'close-up')).toBe(false);
            expect(isLexicalMatch('closes', 'close-up')).toBe(false);
        });
    });

    describe('resolveTermsToTags', () => {
        test('resolves a joined tag to its hyphenated spelling without a theme vector', async () => {
            const ac = stubAutocomplete({ closeup: [], closeu: [], close: ['close-up', 'close'] });
            await expect(resolveTermsToTags(['closeup'], { title: '10 Hours' }, baseDeps(ac))).resolves.toEqual([
                'close-up',
            ]);
        });

        test('resolves a spaced tag to its hyphenated spelling without a theme vector', async () => {
            const ac = stubAutocomplete({ 'close up': ['close-up', 'close'] });
            await expect(resolveTermsToTags(['close up'], { title: '10 Hours' }, baseDeps(ac))).resolves.toEqual([
                'close-up',
            ]);
        });

        test('does not resolve warm to the tag returned by the shortened war probe', async () => {
            const ac = stubAutocomplete({ warm: [], war: ['war'] });
            const challenge = {
                title: 'Warming Colors',
                welcome_message: 'If you have photos with dominant shades of red, orange and yellow, share them.',
            };
            await expect(resolveTermsToTags(['warm'], challenge, baseDeps(ac))).resolves.toEqual([]);
            expect(ac).toHaveBeenLastCalledWith('tok', 'war', 'member-hash');
        });

        test('resolves the Stairs case: "stair" -> "staircase" via the semantic branch', async () => {
            const ac = stubAutocomplete({ stair: ['staircase'] });
            const tags = await resolveTermsToTags(['stair'], { title: 'Stairs' }, baseDeps(ac));
            expect(tags).toEqual(['staircase']);
        });

        test('resolves a compound term to its three spellings, rejecting a bare part', async () => {
            // The compound term vetts each candidate: "close up", "close-up" and
            // "closeup" are the term itself; "close" and "closes" are rejected
            // by the lexical guard (and the semantic branch embeds each tag in
            // compound mode, so a "Close-up" tag scores the close-up vector).
            const ac = stubAutocomplete({ 'close-up': ['close up', 'close-up', 'closeup', 'close', 'closes'] });
            const tags = await resolveTermsToTags(['close-up'], { title: 'Close Up', url: 'close-up' }, baseDeps(ac));
            expect(tags).toEqual(['close up', 'close-up', 'closeup']);
        });

        test('rejects same-prefix noise that is off theme', async () => {
            // The live endpoint answers "fac" with this list after a miss.
            const ac = stubAutocomplete({ face: [], fac: ['face', 'factory', 'manufacturing'] });
            const tags = await resolveTermsToTags(['face'], { title: 'Faces In Things' }, baseDeps(ac));
            expect(tags).toEqual(['face']);
        });

        test('backs the term off a character when the full term misses', async () => {
            // "stairs" itself resolves to nothing — autocomplete is a SUBSTRING
            // match and no tag contains "stairs".
            const ac = stubAutocomplete({ stairs: [], stair: ['staircase'] });
            const tags = await resolveTermsToTags(['stairs'], { title: 'Stairs' }, baseDeps(ac));
            expect(tags).toEqual(['staircase']);
            expect(ac).toHaveBeenCalledTimes(2);
        });

        test('stops backing off once the server answers, even if nothing passes validation', async () => {
            // A shorter probe can only be looser, so widening a match we just
            // judged off-theme would spend round-trips to get a worse answer.
            const ac = stubAutocomplete({ zzzz: ['bicycle'], zzz: ['bicycle', 'wheel'] });
            const tags = await resolveTermsToTags(['zzzz'], { title: 'Flowers' }, baseDeps(ac));
            expect(tags).toEqual([]);
            expect(ac).toHaveBeenCalledTimes(1);
        });

        test('never probes below three characters', async () => {
            const ac = stubAutocomplete({});
            await resolveTermsToTags(['abcd'], { title: 'Whatever' }, baseDeps(ac));
            for (const [, probe] of ac.mock.calls) expect(probe.length).toBeGreaterThanOrEqual(3);
        });

        test('caps the number of resolved tags', async () => {
            const ac = stubAutocomplete({ flower: ['flower', 'flowers', 'sunflower', 'flower bouquet'] });
            const tags = await resolveTermsToTags(['flower'], { title: 'Flowers' }, baseDeps(ac));
            expect(tags.length).toBeLessThanOrEqual(MAX_RESOLVED_TAGS);
        });

        test('deduplicates tags surfaced by more than one term', async () => {
            const ac = stubAutocomplete({ flower: ['flower'], bloom: ['flower'] });
            const tags = await resolveTermsToTags(['flower', 'bloom'], { title: 'Flowers' }, baseDeps(ac));
            expect(tags).toEqual(['flower']);
        });

        test('returns [] rather than throwing when the lookup rejects', async () => {
            // A fill must never fail because an optional enhancement did.
            const ac = jest.fn(async () => {
                throw new Error('network down');
            });
            await expect(resolveTermsToTags(['stair'], { title: 'Stairs' }, baseDeps(ac))).resolves.toEqual([]);
        });

        test('returns [] when resolution is not wired up', async () => {
            await expect(resolveTermsToTags(['stair'], { title: 'Stairs' }, invalid({}))).resolves.toEqual([]);
            const ac = stubAutocomplete({ stair: ['staircase'] });
            await expect(
                resolveTermsToTags(['stair'], { title: 'Stairs' }, { ...baseDeps(ac), memberId: '' }),
            ).resolves.toEqual([]);
            expect(ac).not.toHaveBeenCalled();
        });

        test('returns [] for no terms', async () => {
            const ac = stubAutocomplete({ stair: ['staircase'] });
            await expect(resolveTermsToTags([], { title: 'Stairs' }, baseDeps(ac))).resolves.toEqual([]);
            expect(ac).not.toHaveBeenCalled();
        });
    });
});
