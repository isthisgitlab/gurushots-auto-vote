/**
 * Tests for the semantic scorer orchestrator (getSemanticScores), exercised
 * end-to-end against the real shipped lexicon data. (tests/setup.ts mocks
 * fs/path, so the asset loader is mocked to return the real JSON — see
 * lexicon.test.ts for the same pattern.)
 *
 * Headline behavior: a "Feline Friends" challenge ranks a cat photo above an
 * unrelated one — which the lexical matcher cannot do.
 */

const realFs = jest.requireActual<typeof import('node:fs')>('fs');
const realPath = jest.requireActual<typeof import('node:path')>('path');
const mockLexicon = JSON.parse(
    realFs.readFileSync(realPath.join(__dirname, '..', '..', '..', 'src', 'assets', 'semantic-vectors.json'), 'utf8'),
) as RawLexicon;

jest.mock('../../../src/ts/core/services/semantic/assets', () => ({
    loadLexiconAsset: async () => mockLexicon,
    ASSET_NAME: 'semantic-vectors.json',
    __resetForTests: () => {},
}));
jest.mock('../../../src/ts/core/services/semantic/diagnostics', () => ({
    diagnostics: { record: jest.fn() },
    shouldCollect: jest.fn(() => false),
}));

const { getSemanticScores, __resetForTests } =
    require('../../../src/ts/core/services/semantic') as typeof semanticModule;
const { diagnostics, shouldCollect } = jest.mocked(
    require('../../../src/ts/core/services/semantic/diagnostics') as typeof diagnosticsModule,
);
import lexicon = require('../../../src/ts/core/services/semantic/lexicon');
import type * as semanticModule from '../../../src/ts/core/services/semantic';
import type * as diagnosticsModule from '../../../src/ts/core/services/semantic/diagnostics';
import type { RawLexicon } from '../../../src/ts/core/types/semantic';
import type * as photoPickerModule from '../../../src/ts/core/services/photoPicker';
import { invalid } from '../../helpers/invalid';
const { SEMANTIC_MATCH_FLOOR, SEMANTIC_SUPPORT_CAP, pickPhotosForChallenge } =
    require('../../../src/ts/core/services/photoPicker') as typeof photoPickerModule;
const { resolveSemanticScores } =
    require('../../../src/ts/core/services/autoFill') as typeof import('../../../src/ts/core/services/autoFill');

const challenge = {
    title: 'Feline Friends',
    url: 'feline-friends',
    welcome_message: 'Show us your best cats',
};

describe('getSemanticScores — lexicon backend, end-to-end', () => {
    beforeEach(() => {
        __resetForTests();
        lexicon.__resetForTests();
        diagnostics.record.mockClear();
        shouldCollect.mockReturnValue(false);
    });

    test('physical seating scores above Sea and Parliament', async () => {
        const seating = {
            title: 'Have A Seat',
            welcome_message:
                'Capture anything that is related to sitting. It could be a person or animal sitting or simply an object made for sitting.',
        };
        const photos = ['Sitting', 'Chair', 'Bench', 'Stool', 'Sea', 'Parliament'].map((label) => ({
            id: label,
            labels: [label],
        }));
        const scores = await getSemanticScores(seating, photos);
        for (const label of ['Sitting', 'Chair', 'Bench', 'Stool']) {
            expect(scores!.get(label)!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        }
        for (const label of ['Sea', 'Parliament']) {
            expect(scores!.get(label)!.score).toBeLessThan(SEMANTIC_MATCH_FLOOR / 100);
        }
    });

    test('real resolver ranks complete seating labels ahead of broad vector matches', async () => {
        const seating = invalid<import('../../../src/ts/core/types/gurushots').Challenge>({
            id: 'c1',
            title: 'Have A Seat',
            welcome_message: 'Capture anything that is related to sitting.',
        });
        const photos = ['Sitting Bull', 'Desk', 'Seated', 'Sit', 'Chair'].map((label) => ({
            id: label,
            labels: [label],
            permission: { allowed: true, message: null },
        }));
        const scores = await resolveSemanticScores(seating, photos, { getSemanticScores });
        expect(scores!.get('Seated')!.score).toBe(1);
        expect(scores!.get('Sit')!.score).toBe(1);
        expect(scores!.get('Chair')!.score).toBe(1);
        expect(scores!.has('Sitting Bull')).toBe(false);
        expect(scores!.has('Desk')).toBe(false);
        expect(pickPhotosForChallenge(seating, photos, 3, { semanticScores: scores })).toEqual(
            expect.arrayContaining(['Seated', 'Sit', 'Chair']),
        );
        const withoutSeating = await resolveSemanticScores(seating, photos.slice(0, 2), { getSemanticScores });
        expect(withoutSeating!.size).toBe(0);
    });

    test('recognizes physical furniture heads and rejects civic or unrelated labels', async () => {
        const seating = invalid<import('../../../src/ts/core/types/gurushots').Challenge>({
            id: 'c1',
            title: 'Have A Seat',
            welcome_message: 'Capture anything that is related to sitting.',
        });
        const photos = [
            { id: 'politics', labels: ['Chair', 'Government'] },
            { id: 'parliament', labels: ['Chair', 'Parliament'] },
            { id: 'committee', labels: ['Committee Chair', 'Government'] },
            { id: 'judicial', labels: ['Judicial Bench'] },
            { id: 'committee-architecture', labels: ['Committee Chair', 'Architecture'] },
            { id: 'judicial-interior', labels: ['Judicial Bench', 'Interior'] },
            { id: 'government-chair', labels: ['Government Chair'] },
            { id: 'government-office-chair', labels: ['Government Office Chair'] },
            { id: 'rocking-government', labels: ['Rocking Chair', 'Government'] },
            ...['Chairs', 'Rocking Chair', 'Sofas', 'Chair Lift', 'Sitting Bull'].map((label) => ({
                id: label,
                labels: [label],
            })),
        ].map((photo) => ({ ...photo, permission: { allowed: true, message: null } }));
        const scores = await resolveSemanticScores(seating, photos, { getSemanticScores });
        for (const id of ['Chairs', 'Rocking Chair', 'Sofas', 'rocking-government', 'government-office-chair'])
            expect(scores!.get(id)?.score).toBe(1);
        for (const id of [
            'politics',
            'parliament',
            'committee',
            'judicial',
            'committee-architecture',
            'judicial-interior',
            'government-chair',
            'Chair Lift',
            'Sitting Bull',
        ])
            expect(scores!.has(id)).toBe(false);
        const couch = { id: 'couch', labels: ['Couch'], permission: { allowed: true, message: null } };
        for (const photo of photos.filter((photo) => photo.id === 'committee' || photo.id === 'judicial')) {
            const pair = [photo, couch];
            const pairScores = await resolveSemanticScores(seating, pair, { getSemanticScores });
            expect(pickPhotosForChallenge(seating, pair, 1, { semanticScores: pairScores })).toEqual(['couch']);
        }
    });

    test('collects only missing word stems without changing semantic scores', async () => {
        shouldCollect.mockReturnValue(true);
        const scores = await getSemanticScores({ title: 'Flowers', url: 'flowers' }, [
            { id: 'one', labels: ['Sunflower', 'Zzqqxx'] },
        ]);
        expect(scores!.get('one')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(diagnostics.record).toHaveBeenCalledWith('flowers', {
            themeWords: [],
            labelWords: ['zzqqxx'],
            noThemeVector: false,
            noLabelVectors: false,
            noOnThemeScore: false,
        });
    });

    test('records an out-of-vocabulary theme before the scorer falls back', async () => {
        shouldCollect.mockReturnValue(true);
        expect(
            await getSemanticScores({ title: 'Zzqqxx', url: 'zzqqxx' }, [{ id: 'one', labels: ['Zzqqxx'] }]),
        ).toBeNull();
        expect(diagnostics.record).toHaveBeenCalledWith('zzqqxx', {
            themeWords: ['zzqqxx'],
            labelWords: ['zzqqxx'],
            noThemeVector: true,
            noLabelVectors: true,
            noOnThemeScore: false,
        });
    });

    test('uses a title when no challenge ID or URL exists and records a sub-floor result', async () => {
        shouldCollect.mockReturnValue(true);
        const scores = await getSemanticScores({ title: 'Flowers' }, [{ id: 'car', labels: ['sedan'] }]);
        expect(scores!.get('car')!.score).toBeLessThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(diagnostics.record).toHaveBeenCalledWith('Flowers', {
            themeWords: [],
            labelWords: [],
            noThemeVector: false,
            noLabelVectors: false,
            noOnThemeScore: true,
        });
    });

    test('a diagnostics write failure does not change the selected semantic score', async () => {
        shouldCollect.mockReturnValue(true);
        diagnostics.record.mockImplementationOnce(() => {
            throw new Error('diagnostics unavailable');
        });
        const scores = await getSemanticScores({ title: 'Flowers' }, [{ id: 'flower', labels: ['sunflower'] }]);
        expect(scores!.get('flower')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
    });

    test('ranks an on-theme (cat) photo above an off-theme (car) one', async () => {
        const photos = [
            { id: 'cat', labels: ['cat', 'kitten', 'whiskers'] },
            { id: 'car', labels: ['automobile', 'sedan', 'wheel'] },
        ];
        const scores = await getSemanticScores(challenge, photos);
        expect(scores).toBeInstanceOf(Map);
        expect(scores!.get('cat')!.score).toBeGreaterThan(scores!.get('car')!.score);
        expect(scores!.get('cat')!.score).toBeGreaterThan(0.5);
    });

    test('religious and historical labels outrank incidental modern-art tags', async () => {
        const challenge = { title: 'History vs Religion' };
        const photos = [
            { id: 'church', labels: ['Church', 'Candle', 'Altar'] },
            { id: 'altar', labels: ['Altar', 'Candle'] },
            { id: 'history', labels: ['Historical', 'Museum', 'Artifact'] },
            {
                id: 'portrait',
                labels: `Face
Head
Person
Photography
Portrait
Clothing
Hat
Cap
Accessories
Jewelry
Necklace
Adult
Female
Woman
Lady
Body Part
Neck
Art
Painting
Wood
Coat
Jacket
Costume
Architecture
Building
Wall
Beanie
Skin
Fashion
Modern Art
Tattoo
Baseball Cap`.split('\n'),
            },
        ];
        const scores = await getSemanticScores(challenge, photos);
        expect(scores!.get('church')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(scores!.get('history')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(scores!.get('church')!.score).toBeGreaterThan(scores!.get('portrait')!.score);
        expect(scores!.get('altar')!.score).toBeGreaterThan(scores!.get('portrait')!.score);
        expect(scores!.get('history')!.score).toBeGreaterThan(scores!.get('portrait')!.score);
        expect(
            pickPhotosForChallenge(
                challenge,
                photos.map((photo) => ({ ...photo, permission: { allowed: true } })),
                3,
                { semanticScores: scores },
            ),
        ).toEqual(['history', 'church', 'altar']);
    });

    test('all scores are clamped to 0..1 and support is bounded by the cap', async () => {
        const scores = await getSemanticScores(challenge, [{ id: 'cat', labels: ['cat'] }]);
        for (const v of scores!.values()) {
            expect(v.score).toBeGreaterThanOrEqual(0);
            expect(v.score).toBeLessThanOrEqual(1);
            expect(v.support).toBeGreaterThanOrEqual(0);
            expect(v.support).toBeLessThanOrEqual(SEMANTIC_SUPPORT_CAP);
        }
    });

    test('returns null when no photo carries labels', async () => {
        expect(await getSemanticScores(challenge, [{ id: 'x' }, { id: 'y', labels: [] }])).toBeNull();
    });

    test('returns null for empty / non-array photo sets', async () => {
        expect(await getSemanticScores(challenge, [])).toBeNull();
        expect(await getSemanticScores(challenge, invalid(null))).toBeNull();
    });

    test('skips photos whose labels are all out-of-vocabulary, scores the rest', async () => {
        const photos = [
            { id: 'cat', labels: ['cat'] },
            { id: 'oov', labels: ['zzqqxx'] },
        ];
        const scores = await getSemanticScores(challenge, photos);
        expect(scores!.has('cat')).toBe(true);
        expect(scores!.has('oov')).toBe(false);
    });

    test('returns null when the challenge has no usable theme text', async () => {
        expect(await getSemanticScores({}, [{ id: 'cat', labels: ['cat'] }])).toBeNull();
    });

    test('a letter challenge whose title names nothing but the letter has no theme', async () => {
        // The letter phrases are stripped and the slug ("the-letter-s") is not
        // consulted, so the semantic tier goes inert instead of ranking against
        // the noun "letter".
        expect(
            await getSemanticScores({ title: 'The Letter "S"', url: 'the-letter-s' }, [{ id: 'cat', labels: ['cat'] }]),
        ).toBeNull();
    });

    test('multi-word labels reach the lexicon', async () => {
        // The lexicon keys are stemmed single tokens (plus the shipped
        // compounds), so a raw multi-word label looked up as one string only
        // hits when the merge knows the compound. Labels are word-stemmed
        // first either way, which is what lets the max be taken over labels
        // rather than words.
        const scores = await getSemanticScores({ title: 'Underwater' }, [{ id: 'seaLife', labels: ['Sea Life'] }]);
        expect(scores).not.toBeNull();
        expect(scores!.get('seaLife')!.score).toBeGreaterThan(0);
    });

    test('the semantic tier carries the theme when the lexical matcher cannot', async () => {
        // The Farm Life case in one assertion. No word of it appears in either
        // photo's labels, so the lexical scorer rates BOTH zero and would fall
        // through to view count. The lexicon is what knows a cow belongs on a farm
        // and a fish does not.
        const challenge = { title: 'The Farm Life', url: 'the-farm-life' };
        const scores = await getSemanticScores(challenge, [
            { id: 'sea', labels: ['Sea Life', 'Underwater', 'Fish'] },
            { id: 'farm', labels: ['Cow', 'Barn', 'Pasture'] },
        ]);
        expect(scores!.get('farm')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(scores!.get('sea')!.score).toBeLessThan(SEMANTIC_MATCH_FLOOR / 100);
    });

    test('compound labels are matched via the lexicon, not the string matcher', async () => {
        // matches() is prefix-based, so it cannot see that "sunflower" is a kind of
        // "flower" (suffix matching was rejected — it would also equate "rain" with
        // "train"). "is a kind of" is the lexicon's job; this pins that it does it.
        const scores = await getSemanticScores({ title: 'Flowers' }, [
            { id: 'sunflower', labels: ['Sunflower'] },
            { id: 'car', labels: ['Sedan'] },
        ]);
        expect(scores!.get('sunflower')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(scores!.get('car')!.score).toBeLessThan(SEMANTIC_MATCH_FLOOR / 100);
    });

    test('a "Close Up" theme scores a compound label above its mere prefixes', async () => {
        // The label "Close-up" embeds as the close-up vector — the same term
        // the theme pools — and the word-vector neighbour "Macro photography"
        // also clears the floor. The surface prefixes "closed" and "door" sit
        // far below both, so a photo labelled "Closed" cannot ride the theme.
        const scores = await getSemanticScores({ title: 'Close Up', url: 'close-up' }, [
            { id: 'closeup', labels: ['Close-up'] },
            { id: 'macro', labels: ['Macro photography'] },
            { id: 'closed', labels: ['Closed'] },
            { id: 'door', labels: ['Door'] },
        ]);
        expect(scores!.get('closeup')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(scores!.get('macro')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(scores!.get('closeup')!.score).toBeGreaterThan(scores!.get('macro')!.score);
        expect(scores!.get('macro')!.score).toBeGreaterThan(scores!.get('closed')!.score);
        expect(scores!.get('closed')!.score).toBeGreaterThan(scores!.get('door')!.score);
        expect(scores!.get('closed')!.score).toBeLessThan(SEMANTIC_MATCH_FLOOR / 100);
        expect(scores!.get('door')!.score).toBeLessThan(SEMANTIC_MATCH_FLOOR / 100);
    });

    describe("support — the photo's OTHER labels", () => {
        test('two photos peaking on the SAME label are separated by the rest of their labels', async () => {
            // The case the support count exists for, and it is the fill's normal
            // shape: the challenge resolves to one tag, the search returns photos
            // that all carry it, so every candidate peaks on that same label and
            // the max cannot tell them apart. Only the remaining labels can.
            const scores = await getSemanticScores({ title: 'Flowers', url: 'flowers' }, [
                { id: 'onTheme', labels: ['Sunflower', 'Rose', 'Garden'] },
                { id: 'incidental', labels: ['Sunflower', 'Sedan', 'Breakfast'] },
            ]);
            // Identical headline score — the tier above is blind here, by design.
            expect(scores!.get('onTheme')!.score).toBeCloseTo(scores!.get('incidental')!.score, 10);
            expect(scores!.get('onTheme')!.support).toBeGreaterThan(scores!.get('incidental')!.support);
            expect(scores!.get('incidental')!.support).toBe(1);
        });

        test('an off-theme photo gets no support', async () => {
            const scores = await getSemanticScores({ title: 'Flowers', url: 'flowers' }, [
                { id: 'off', labels: ['Sedan', 'Breakfast'] },
            ]);
            expect(scores!.get('off')!.score).toBeLessThan(SEMANTIC_MATCH_FLOOR / 100);
            expect(scores!.get('off')!.support).toBe(0);
        });

        test('an on-theme photo always counts its own peaking label', async () => {
            const scores = await getSemanticScores({ title: 'Flowers' }, [{ id: 'one', labels: ['Sunflower'] }]);
            expect(scores!.get('one')!.score).toBeGreaterThan(SEMANTIC_MATCH_FLOOR / 100);
            expect(scores!.get('one')!.support).toBe(1);
        });

        test('support saturates at the cap rather than rewarding a long label list', async () => {
            // Without the cap this tier would rank "carries many loosely related
            // tags" above "is genuinely about the theme" — the failure that made
            // mean-pooling wrong, wearing a different hat.
            const many = ['Cat', 'Kitten', 'Feline', 'Tabby'];
            const scores = await getSemanticScores({ title: 'Feline Friends' }, [{ id: 'cats', labels: many }]);
            expect(scores!.get('cats')!.support).toBe(SEMANTIC_SUPPORT_CAP);
        });

        test('a label outside the pruned vocabulary contributes no support', async () => {
            // The shipped lexicon is a pruned vocabulary, so a perfectly on-theme
            // vision label can simply be absent from it ("handrail" is). Such a
            // label is skipped, exactly as it is for the max — this tier never
            // invents signal the lexicon does not have, it just goes quiet.
            const scores = await getSemanticScores({ title: 'Flowers' }, [
                { id: 'oov', labels: ['Sunflower', 'Zzqqxx', 'Handrail'] },
            ]);
            expect(scores!.get('oov')!.support).toBe(1);
        });
    });
});
