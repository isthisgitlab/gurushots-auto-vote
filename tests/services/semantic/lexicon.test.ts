/**
 * Tests for the static word-vector lexicon backend.
 *
 * tests/setup.ts mocks `fs`/`path` globally, so the cross-platform asset loader
 * (assets.ts) can't read the real file here. We mock that loader to hand back
 * the real shipped lexicon JSON (read via requireActual) and exercise the
 * lexicon math against actual data. The platform loader itself is integration
 * code, exercised in real runs.
 *
 * The vectors are real pretrained GloVe embeddings (mean-centered and
 * cluster-retrofitted — see scripts/fetch-embeddings.ts), so synonyms do NOT
 * embed to identical vectors. The properties
 * under test are the ones the picker actually relies on: synonym pairs land
 * clearly above the semantic floor, unrelated pairs land clearly below it, and
 * the broad theme vocabulary (colors, events, animals, sports…) is present.
 */

const realFs = jest.requireActual<typeof import('node:fs')>('fs');
const realPath = jest.requireActual<typeof import('node:path')>('path');
const mockLexicon = JSON.parse(
    realFs.readFileSync(realPath.join(__dirname, '..', '..', '..', 'src', 'assets', 'semantic-vectors.json'), 'utf8'),
) as RawLexicon & { surfaces: Record<string, string> };

jest.mock('../../../src/ts/core/services/semantic/assets', () => ({
    loadLexiconAsset: async () => mockLexicon,
    ASSET_NAME: 'semantic-vectors.json',
    __resetForTests: () => {},
}));

import lexicon = require('../../../src/ts/core/services/semantic/lexicon');
import type * as photoPickerModule from '../../../src/ts/core/services/photoPicker';
import type { RawLexicon } from '../../../src/ts/core/types/semantic';
import { invalid } from '../../helpers/invalid';
const { SEMANTIC_MATCH_FLOOR } = require('../../../src/ts/core/services/photoPicker') as typeof photoPickerModule;

const FLOOR = SEMANTIC_MATCH_FLOOR / 100;

const sim = (a: string[], b: string[]) => lexicon.cosine(lexicon.embed(a), lexicon.embed(b));

describe('semantic lexicon backend', () => {
    beforeEach(() => lexicon.__resetForTests());

    test('loads the lexicon asset', async () => {
        expect(await lexicon.isAvailable()).toBe(true);
    });

    test('returns only surfaces present in the loaded table', async () => {
        expect(lexicon.surfaceOf('danc')).toBeNull();
        await lexicon.init();
        expect(lexicon.surfaceOf('danc')).toBe('dancing');
        expect(lexicon.surfaceOf('seat')).toBe('seats');
        expect(lexicon.surfaceOf('zzqqxx')).toBeNull();
        expect(lexicon.surfaceOf('__proto__')).toBeNull();
    });

    test('seating searches include related physical labels', async () => {
        await lexicon.init();
        expect(lexicon.relatedSearchTerms(['sitting', 'chair'])).toEqual(expect.arrayContaining(['bench', 'stool']));
    });

    test('synonyms across the substring-matcher blind spots score above the floor', async () => {
        await lexicon.init();
        // Each pair is a real gap: no shared substring, so photoPicker.matches()
        // scores 0 — but they mean the same thing, so the semantic tier must
        // place them above SEMANTIC_MATCH_FLOOR (i.e. "on theme").
        expect(sim(['feline'], ['cat'])).toBeGreaterThan(FLOOR);
        expect(sim(['canine'], ['dog'])).toBeGreaterThan(FLOOR);
        expect(sim(['automobile'], ['car'])).toBeGreaterThan(FLOOR);
        expect(sim(['avian'], ['bird'])).toBeGreaterThan(FLOOR);
        expect(sim(['blossom'], ['flower'])).toBeGreaterThan(FLOOR);
        expect(sim(['monochrome'], ['grayscale'])).toBeGreaterThan(FLOOR);
        // Head-final compounds — the exact case the prefix matcher documents as
        // its known cost, delegated to this tier ("sunflower" IS a "flower").
        expect(sim(['sunflower'], ['flower'])).toBeGreaterThan(FLOOR);
    });

    test('the shipped concreteness axis tells a thing from an idea', async () => {
        await lexicon.init();
        // The words the title-subject pass hinges on. None of the ideas is an
        // abstract anchor, so that side is the axis generalising, not recalling
        // a list.
        for (const thing of ['balloon', 'flower', 'lighthouse', 'kite', 'candy']) {
            expect(lexicon.concreteness(thing)).toBeGreaterThan(0.15);
        }
        for (const idea of ['fun', 'love', 'forever', 'culture', 'moment']) {
            expect(lexicon.concreteness(idea)).toBeLessThan(-0.1);
        }
    });

    test('unrelated concepts score below the floor', async () => {
        await lexicon.init();
        expect(sim(['cat'], ['skyscraper'])).toBeLessThan(FLOOR);
        expect(sim(['pizza'], ['bicycle'])).toBeLessThan(FLOOR);
        expect(sim(['wedding'], ['tractor'])).toBeLessThan(FLOOR);
    });

    test('synonyms score far higher than unrelated concepts', async () => {
        await lexicon.init();
        const synonym = sim(['cat'], ['feline']);
        const unrelated = sim(['cat'], ['skyscraper']);
        expect(synonym - unrelated).toBeGreaterThan(0.4);
    });

    test('plural / inflected forms stem to the identical vector', async () => {
        await lexicon.init();
        // "cats" and "cat" share a stem, so they are literally the same lexicon
        // entry — cosine exactly 1 (within float noise).
        expect(sim(['cats'], ['cat'])).toBeGreaterThan(0.999);
        expect(sim(['puppies'], ['puppy'])).toBeGreaterThan(0.999);
    });

    test('the new theme coverage is in vocabulary', async () => {
        await lexicon.init();
        // One probe per expansion area: colors, events, wild animals, marine
        // life, sports, architecture, holidays, emotions, tech, fire.
        for (const word of [
            'red',
            'wedding',
            'lion',
            'whale',
            'soccer',
            'castle',
            'halloween',
            'love',
            'drone',
            'campfire',
        ]) {
            expect(lexicon.embed([word])).not.toBeNull();
        }
    });

    test('ordinary religious and portrait labels have bundled vectors', async () => {
        await lexicon.init();
        for (const word of ['religion', 'church', 'altar', 'shrine', 'prayer', 'tattoo']) {
            expect(lexicon.embed([word])).not.toBeNull();
        }
    });

    test('the bundled concepts offer existing religious and historical tags for a missed title search', async () => {
        await lexicon.init();
        const terms = lexicon.relatedSearchTerms(['religion', 'history']);
        expect(terms).toContain('church');
        expect(terms).toContain('altar');
        expect(terms).toContain('candle');
        expect(terms).toContain('historical');
        expect(terms).toContain('artifact');
        expect(terms).toHaveLength(6);
        expect(lexicon.relatedSearchTerms(['candle'])).not.toContain('church');
    });

    test('a title outside authored concepts expands to a related searchable word', async () => {
        await lexicon.init();
        expect(lexicon.relatedSearchTerms(['flight'])).toContain('plane');
        expect(lexicon.relatedSearchTerms(['school'])).toContain('college');
        expect(lexicon.relatedSearchTerms(['spaceship'])).toContain('spacecraft');
        expect(lexicon.relatedSearchTerms(['flight', 'school'])).toEqual(expect.arrayContaining(['plane', 'college']));
        expect(lexicon.relatedSearchTerms(['history', 'flight'])).toEqual(
            expect.arrayContaining(['historical', 'plane']),
        );
        expect(lexicon.relatedSearchTerms(['geology'])).not.toContain('zoology');
        expect(lexicon.relatedSearchTerms(['unobtainium'])).toEqual([]);
    });

    test('generic expansion searches the source spelling of a stemmed neighbor', async () => {
        const original = mockLexicon.surfaces.plane;
        mockLexicon.surfaces.plane = 'aeroplane';
        try {
            await lexicon.init();
            expect(lexicon.relatedSearchTerms(['flight'])).toContain('aeroplane');
        } finally {
            if (original === undefined) delete mockLexicon.surfaces.plane;
            else mockLexicon.surfaces.plane = original;
        }
    });

    test('generic expansion does not turn a contrast into a matching tag', async () => {
        await lexicon.init();
        for (const [theme, opposite] of [
            ['indoor', 'outdoor'],
            ['outdoor', 'indoor'],
            ['dry', 'wet'],
            ['small', 'large'],
            ['large', 'small'],
            ['north', 'south'],
            ['east', 'west'],
            ['horizontal', 'vertical'],
            ['above', 'below'],
        ]) {
            expect(lexicon.relatedSearchTerms([theme])).not.toContain(opposite);
        }
    });

    test('embed is deterministic', async () => {
        await lexicon.init();
        expect(Array.from(lexicon.embed(['cat', 'kitten'])!)).toEqual(Array.from(lexicon.embed(['cat', 'kitten'])!));
    });

    test('out-of-vocabulary tokens and empty input degrade to null without throwing', async () => {
        await lexicon.init();
        expect(lexicon.embed(['zzqqxx', 'wibblewobble'])).toBeNull();
        expect(lexicon.embed([])).toBeNull();
        expect(lexicon.embed(invalid('not-an-array'))).toBeNull();
    });

    test('cosine is safe with a null operand', () => {
        expect(lexicon.cosine(null, null)).toBe(0);
        expect(lexicon.cosine(null, new Float64Array(4))).toBe(0);
    });
});

describe('compoundOf — the compound table the tokeniser merge consults', () => {
    afterEach(() => lexicon.__resetForTests());

    test('is false before init()', () => {
        expect(lexicon.compoundOf(['close', 'up'])).toBe(false);
    });

    test('is true exactly for the compounds the shipped asset carries', async () => {
        await lexicon.init();
        expect(lexicon.compoundOf(['close', 'up'])).toBe(true);
        expect(lexicon.compoundOf(['still', 'life'])).toBe(true);
        expect(lexicon.compoundOf(['black', 'and', 'white'])).toBe(true);
        // "still-live" (the stem of "still lives") is not a key, so that
        // spelling never merges.
        expect(lexicon.compoundOf(['still', 'live'])).toBe(false);
        expect(lexicon.compoundOf(['blue', 'sky'])).toBe(false);
    });
});

describe('buildTable — v2 packed asset decode', () => {
    // A known 4-dim vector with negative components, quantized at scale 0.01.
    const DIMS = 4;
    const SCALE = 0.01;
    const INT8 = Int8Array.from([127, -127, 5, 0]);
    const packedOf = (int8: Int8Array) => Buffer.from(int8.buffer, int8.byteOffset, int8.byteLength).toString('base64');
    // Buffer-free encoder for tests that run with global.Buffer removed.
    const packedViaCharCodes = (int8: Int8Array) =>
        btoa(String.fromCharCode(...Array.from(int8, (b) => (b + 256) % 256)));
    const asset = (packed: Record<string, unknown>): RawLexicon => ({ version: 2, dims: DIMS, scale: SCALE, packed });

    test('round-trips values, including negative components', () => {
        const table = lexicon.buildTable(asset({ word: packedOf(INT8) }));
        expect(table).not.toBeNull();
        const vec = table!.words.get('word')!;
        expect(Array.from(vec).map((x) => Number(x.toFixed(4)))).toEqual([1.27, -1.27, 0.05, 0]);
    });

    test('decodes identically through the atob fallback (no Buffer)', () => {
        // The Android WebView has no Buffer — the fallback must reinterpret
        // char codes > 127 as negative bytes. A sign bug here corrupts every
        // negative component silently, so pin byte-for-byte equality.
        const packed = { word: packedOf(INT8) };
        const viaBuffer = lexicon.buildTable(asset(packed));
        const originalBuffer = global.Buffer;
        try {
            delete (global as { Buffer?: BufferConstructor }).Buffer;
            const viaAtob = lexicon.buildTable(asset(packed));
            expect(Array.from(viaAtob!.words.get('word')!)).toEqual(Array.from(viaBuffer!.words.get('word')!));
        } finally {
            global.Buffer = originalBuffer;
        }
    });

    test('skips malformed entries but keeps the valid ones', () => {
        const table = lexicon.buildTable(
            asset({
                ok: packedOf(INT8),
                wrongDims: packedOf(Int8Array.from([1, 2])),
                notAString: 42,
                empty: '',
            }),
        );
        expect(table!.words.size).toBe(1);
        expect(table!.words.has('ok')).toBe(true);
    });

    test('rejects non-v2 / structurally invalid assets', () => {
        expect(lexicon.buildTable(null)).toBeNull();
        expect(lexicon.buildTable({})).toBeNull();
        expect(lexicon.buildTable(invalid({ version: 1, dims: 4, scale: 1, words: {} }))).toBeNull();
        expect(lexicon.buildTable({ version: 2, dims: NaN, scale: 1, packed: {} })).toBeNull();
        expect(lexicon.buildTable({ version: 2, dims: 4, scale: NaN, packed: {} })).toBeNull();
        expect(lexicon.buildTable({ version: 2, dims: 4, scale: 1, packed: {} })).toBeNull();
    });

    test('an entry that makes atob throw is skipped, not fatal (no-Buffer path)', () => {
        const originalBuffer = global.Buffer;
        try {
            delete (global as { Buffer?: BufferConstructor }).Buffer;
            const table = lexicon.buildTable(asset({ ok: packedViaCharCodes(INT8), bad: '!!!not-base64!!!' }));
            expect(table!.words.size).toBe(1);
            expect(table!.words.has('ok')).toBe(true);
        } finally {
            global.Buffer = originalBuffer;
        }
    });
});
