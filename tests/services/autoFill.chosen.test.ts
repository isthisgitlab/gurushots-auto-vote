/**
 * The user's chosen photos through every fill path: they rank first, a chosen
 * photo the themed fetch missed is looked up once (and remembered), Submit Only
 * Chosen Photos skips a challenge it cannot serve — except for manual fills and
 * emergency fill — and the emergency stand-down check agrees with the runner.
 */

import type * as autoFillModule from '../../src/ts/core/services/autoFill';
import type * as chosenPhotosModule from '../../src/ts/core/services/autoFill/chosenPhotos';
import type * as verifyModule from '../../src/ts/core/services/autoFill/pipeline/verify';
import type * as photoPickerModule from '../../src/ts/core/services/photoPicker';
import type * as challengeFixturesModule from '../helpers/challengeFixtures';
import type * as entryAgeStoreModule from '../../src/ts/core/entryAgeStore';
import type { FillDeps, FillLogger, FillSettings, RankDeps } from '../../src/ts/core/types/autoFill';
import type { FillSchedule } from '../../src/ts/core/services/scheduleRemap';
import type { PickerPhoto, ScoredCandidate } from '../../src/ts/core/types/photoPicker';
import type { PhotoPoolBlock } from '../../src/ts/core/types/stores';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import { invalid } from '../helpers/invalid';

jest.mock('../../src/ts/core/services/semantic/lexicon', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/services/semantic/lexicon')>(
        '../../src/ts/core/services/semantic/lexicon',
    ),
}));
// photoStats persists its cache through this store; keep it in memory.
jest.mock('../../src/ts/core/settings/storage', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/settings/storage')>('../../src/ts/core/settings/storage'),
    createJsonStore: () => ({
        readRaw: () => null,
        writeRaw: () => {},
        getFilePath: () => '/tmp/photo-stats.json',
        initializeAsync: async () => {},
    }),
}));

const {
    maybeAutoFillChallenge,
    maybeEmergencyFillChallenge,
    evaluateEmergencyFill,
    fillChallengeNow,
    submitNewEntryForAction,
    reflectNewEntry,
    rankCandidatesForChallenge,
    scanFillCandidates,
    __resetMemberIdCache,
} = require('../../src/ts/core/services/autoFill') as typeof autoFillModule;
const { forgetChosenPhotosMemory, logChosenSkipOnce, logPoolBlockOnce, resolveChosenPhotos } =
    require('../../src/ts/core/services/autoFill/chosenPhotos') as typeof chosenPhotosModule;
const { resolveMissingChosen, refuseRememberedChosen, lastWalkStoppedAtPageCap } =
    require('../../src/ts/core/services/autoFill/chosenWalkMemo') as typeof import('../../src/ts/core/services/autoFill/chosenWalkMemo');
const { buildChallenge } = require('../helpers/challengeFixtures') as typeof challengeFixturesModule;
const { verifyFillPick, recordUncertainSubmission } =
    require('../../src/ts/core/services/autoFill/pipeline/verify') as typeof verifyModule;
const { buildChosenCandidates } = require('../../src/ts/core/services/photoPicker') as typeof photoPickerModule;
const { createMemoryEntryAgeLedger } = require('../../src/ts/core/entryAgeStore') as typeof entryAgeStoreModule;

const NOW = 1_000_000;

const photo = (id: string, labels: string[] = ['Pink'], extra: Partial<PickerPhoto> = {}): PickerPhoto => ({
    id,
    labels,
    upload_date: 9000,
    permission: { allowed: true, message: null },
    ...extra,
});

// A due fill: one entry, a 4-slot challenge ten minutes from closing.
const makeChallenge = ({
    entries = [{ id: 'existing' }],
    swaps,
    maxSubmits = 4,
    closeIn = 600,
    title = 'Pink',
}: {
    entries?: unknown[];
    swaps?: unknown[];
    maxSubmits?: number;
    closeIn?: number;
    title?: string;
} = {}) =>
    buildChallenge({
        id: 'c1',
        title,
        url: 'pink23',
        max_photo_submits: maxSubmits,
        close_time: NOW + closeIn,
        member: { ranking: { entries, swaps } },
    });

const makeLog = () => {
    const lines: Record<'info' | 'warning' | 'success' | 'error' | 'debug', string[]> = {
        info: [],
        warning: [],
        success: [],
        error: [],
        debug: [],
    };
    const cat = {
        info: (m: string) => lines.info.push(m),
        warning: (m: string) => lines.warning.push(m),
        success: (m: string) => lines.success.push(m),
        error: (m: string) => lines.error.push(m),
        debug: (m: string) => lines.debug.push(m),
    };
    const logger = invalid<FillLogger>({
        withCategory: () => cat,
        challengeTag: (c: Parameters<FillLogger['challengeTag']>[0]) =>
            `[Challenge ${c && typeof c === 'object' ? c.id : c}]`,
    });
    return { logger, lines };
};

type SettingsSpec = {
    autoSubmit?: boolean;
    chosen?: unknown;
    only?: boolean;
    inOrder?: boolean;
    must?: string[];
    submitWithoutTagMatch?: boolean;
    emergencySubmit?: number;
    schedule?: FillSchedule;
    /** What the phase's photo pool says (settings getChosenPoolView); absent: the stub has no such function. */
    poolBlock?: PhotoPoolBlock | null;
};

const makeSettings = ({
    autoSubmit = true,
    chosen = [],
    only = false,
    inOrder = false,
    must = [],
    submitWithoutTagMatch = true,
    emergencySubmit = 300,
    schedule = [
        { count: 2, seconds: 1800 },
        { count: 3, seconds: 1200 },
        { count: 4, seconds: 600 },
    ],
    poolBlock,
}: SettingsSpec = {}): jest.MockedObject<FillSettings> =>
    invalid({
        ...(poolBlock === undefined
            ? {}
            : {
                  getChosenPoolView: jest.fn(() =>
                      poolBlock === null
                          ? null
                          : { name: 'Wall', only: true, inOrder: false, ids: [], block: poolBlock },
                  ),
              }),
        getEffectiveSetting: jest.fn((key: string) => {
            switch (key) {
                case 'autoSubmit':
                    return autoSubmit;
                case 'autoSubmitSchedule':
                    return schedule;
                case 'submitWithoutTagMatch':
                    return submitWithoutTagMatch;
                case 'emergencySubmit':
                    return emergencySubmit;
                case 'chosenPhotos':
                    return chosen;
                case 'chosenPhotosOnly':
                    return only;
                case 'chosenPhotosInOrder':
                    return inOrder;
                default:
                    return null;
            }
        }),
        getEffectiveTagSetting: jest.fn((key: string) => (key === 'mustIncludeTags' ? must : [])),
        getEffectiveIgnoreTitleWords: jest.fn(() => null),
    });

/**
 * A library whose themed search (a `search` term) only finds the pink photos,
 * like the live endpoint's tag search, while the unfiltered read returns all.
 */
const makeLibrary = (library: PickerPhoto[]) =>
    jest.fn(async (_id: string | number, _token: string, options: { search?: string; paginate?: boolean } = {}) =>
        options.search
            ? library.filter((p) => (p.labels ?? []).some((l) => l.toLowerCase() === options.search?.toLowerCase()))
            : library,
    );

const submitOk = () => jest.fn(async () => invalid({ ok: true, raw: { success: true } }));

type DepsSpec = {
    settings?: SettingsSpec;
    library?: PickerPhoto[];
    walkItems?: PickerPhoto[];
    walkTruncated?: boolean;
    member?: string | null;
    logger?: FillLogger;
    extra?: Record<string, unknown>;
};

const makeDeps = ({
    settings = {},
    library = [photo('theme-a'), photo('theme-b')],
    walkItems = library,
    walkTruncated = false,
    member = 'member-1',
    logger = makeLog().logger,
    extra = {},
}: DepsSpec = {}) => {
    const submitToChallenge = submitOk();
    const getEligiblePhotosWalk = jest.fn(async () => ({
        items: walkItems,
        truncated: walkTruncated,
        nextStart: walkItems.length,
    }));
    const rankVisually = jest.fn(
        async (
            _c: unknown,
            ids: string[],
            _e: unknown,
            want: number,
            _options?: { onVisualEvidence?: (accepted: Set<string>) => void },
        ) => ids.slice(0, want),
    );
    const deps = {
        settings: makeSettings(settings),
        logger,
        getEligiblePhotos: makeLibrary(library),
        getEligiblePhotosWalk,
        getSemanticScores: jest.fn(async () => null),
        submitToChallenge,
        rankVisually,
        getCurrentMemberProfile: member === null ? undefined : jest.fn(async () => ({ id: member, userName: 'u' })),
        wallClockNow: () => NOW,
        ...extra,
    };
    return deps as typeof deps & FillDeps;
};

const submittedIds = (deps: { submitToChallenge: { mock: { calls: unknown[][] } } }) =>
    deps.submitToChallenge.mock.calls.map((c) => c[1] as string[]);

// What the memo holds for these ids on a challenge: the lookup with no walk allowed.
const recalled = async (challenge: ReturnType<typeof makeChallenge>, ids: string[]) =>
    (
        await resolveMissingChosen({
            challenge,
            token: 'tok',
            ids,
            eligible: [],
            wantCount: ids.length,
            allowWalk: false,
            deps: { logger: makeLog().logger },
            label: 'autoSubmit',
        })
    ).map((p) => p.id);

beforeEach(() => {
    forgetChosenPhotosMemory();
    __resetMemberIdCache();
    jest.restoreAllMocks();
});

test('Three Of A Kind submits only an explicitly chosen eligible photo', async () => {
    const challenge = makeChallenge({ title: 'Three Of A Kind' });
    const library = [photo('apples', ['Apples']), photo('stool', ['Three-legged stool'])];
    const log = makeLog();
    const withoutChoice = makeDeps({ library, settings: { submitWithoutTagMatch: true }, logger: log.logger });
    await maybeAutoFillChallenge(challenge, 'tok', NOW, withoutChoice);
    expect(withoutChoice.submitToChallenge).not.toHaveBeenCalled();
    expect(
        log.lines.info.some((line) =>
            line.includes('requires exactly three subjects of the same kind. Choose a photo for this challenge'),
        ),
    ).toBe(true);

    const withChoice = makeDeps({ library, settings: { chosen: ['apples'], submitWithoutTagMatch: true } });
    await maybeAutoFillChallenge(challenge, 'tok', NOW, withChoice);
    expect(submittedIds(withChoice)).toEqual([['apples']]);
});

describe('chosen photos rank first', () => {
    test('a chosen off-theme photo is submitted ahead of better matches, and the log says who chose it', async () => {
        const { logger, lines } = makeLog();
        const deps = makeDeps({
            logger,
            library: [photo('theme-a'), photo('theme-b'), photo('car', ['Car'])],
            settings: { chosen: ['car'] },
        });
        // The themed search never returns it: it is found by the library walk.
        deps.getEligiblePhotos = makeLibrary([photo('theme-a'), photo('theme-b')]);
        deps.getEligiblePhotosWalk.mockResolvedValue({
            items: [photo('theme-a'), photo('theme-b'), photo('car', ['Car'])],
            truncated: false,
            nextStart: 3,
        });
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['car']]);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        expect(lines.info.some((m) => m.includes('submitted photo car (chosen by you) selection details'))).toBe(true);
        expect(lines.info.some((m) => /looked for your chosen photos.*1 found, 0 not allowed/.test(m))).toBe(true);
    });

    test('a chosen photo already in the themed fetch needs no extra lookup', async () => {
        const deps = makeDeps({ settings: { chosen: ['theme-b'] } });
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['theme-b']]);
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });

    test('looks up a chosen photo after a partial walk when all tag hits were swapped out', async () => {
        const getEligiblePhotos = jest.fn<
            ReturnType<FillDeps['getEligiblePhotos']>,
            Parameters<FillDeps['getEligiblePhotos']>
        >(async (_id, _token, options) => {
            if (options?.search) return [photo('swapped')];
            if (options?.readState) options.readState.truncated = true;
            return [photo('other', ['Portrait'])];
        });
        const deps = makeDeps({
            settings: { chosen: ['car'], only: true },
            walkItems: [photo('car', ['Car'])],
            extra: { getEligiblePhotos },
        });
        const challenge = makeChallenge({ swaps: [{ id: 'swapped' }] });
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        expect(getEligiblePhotos.mock.calls.some(([, , options]) => options?.readState?.truncated)).toBe(true);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        expect(submittedIds(deps)).toEqual([['car']]);
    });

    test('a photo the challenge swapped out is filled again when the user chose it', async () => {
        // Newest upload wins a tie, so the swapped-out photo would rank best on its own.
        const library = [
            photo('theme-a', ['Pink'], { upload_date: 9200 }),
            photo('swapped', ['Pink'], { upload_date: 9500 }),
        ];
        const plain = makeDeps({ library });
        expect(await maybeAutoFillChallenge(makeChallenge({ swaps: [{ id: 'swapped' }] }), 'tok', NOW, plain)).toBe(
            'submitted',
        );
        expect(submittedIds(plain)).toEqual([['theme-a']]);

        // The same photo in the chosen list is allowed back in.
        const chosen = makeDeps({ library, settings: { chosen: ['swapped'] } });
        expect(await maybeAutoFillChallenge(makeChallenge({ swaps: [{ id: 'swapped' }] }), 'tok', NOW, chosen)).toBe(
            'submitted',
        );
        expect(submittedIds(chosen)).toEqual([['swapped']]);
    });

    describe('a chosen photo swapped out and the sole themed hit', () => {
        // The themed search surfaces only the swapped-out chosen photo; the
        // unfiltered walk (no `search` term) returns what `walk` names. The
        // fetch's swapped-aware decisions send this case to the walk, and the
        // walk result alone decides whether the merge has to carry the photo.
        const cornerDeps = (walk: PickerPhoto[]) => {
            const deps = makeDeps({
                library: [photo('swapped', ['Pink'], { upload_date: 9500 })],
                settings: { chosen: ['swapped'] },
            });
            deps.getEligiblePhotos = jest.fn(
                async (_id: string | number, _tok: string, opts: { search?: string } = {}) =>
                    opts.search ? [photo('swapped', ['Pink'], { upload_date: 9500 })] : walk,
            );
            return deps;
        };

        test('the walk finds it and it is submitted', async () => {
            const deps = cornerDeps([photo('swapped', ['Pink'], { upload_date: 9500 })]);
            expect(await maybeAutoFillChallenge(makeChallenge({ swaps: [{ id: 'swapped' }] }), 'tok', NOW, deps)).toBe(
                'submitted',
            );
            expect(submittedIds(deps)).toEqual([['swapped']]);
        });

        test('the walk misses it and the fallback merge still submits it', async () => {
            // The walk mock deliberately OMITS the chosen photo: a whole-library
            // mock would pass it vacuously. Only the merge of the themed result
            // into the walk keeps it in the pool.
            const deps = cornerDeps([photo('offtheme', ['Car'])]);
            expect(await maybeAutoFillChallenge(makeChallenge({ swaps: [{ id: 'swapped' }] }), 'tok', NOW, deps)).toBe(
                'submitted',
            );
            expect(submittedIds(deps)).toEqual([['swapped']]);
        });
    });

    test('the visual re-rank only chooses between chosen photos, and a block it cannot reorder is left alone', async () => {
        const deps = makeDeps({
            library: [photo('theme-a'), photo('theme-b'), photo('theme-c'), photo('theme-d')],
            settings: { chosen: ['theme-b', 'theme-c'] },
        });
        // The model prefers the LAST candidate it is given.
        deps.rankVisually.mockImplementation(async (_c, ids) => [ids[ids.length - 1]]);
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        expect(deps.rankVisually).toHaveBeenCalledTimes(1);
        const shortlist = deps.rankVisually.mock.calls[0][1];
        expect(shortlist.sort()).toEqual(['theme-b', 'theme-c']);
        expect(['theme-b', 'theme-c']).toContain(submittedIds(deps)[0][0]);

        // One chosen photo for one slot: nothing to choose between, no model run —
        // even though the model would have preferred a top-up photo.
        const single = makeDeps({
            library: [photo('theme-a'), photo('theme-b'), photo('theme-c')],
            settings: { chosen: ['theme-b'] },
        });
        single.rankVisually.mockImplementation(async (_c, ids) => [ids[ids.length - 1]]);
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, single);
        expect(single.rankVisually).not.toHaveBeenCalled();
        expect(submittedIds(single)).toEqual([['theme-b']]);
    });

    test("only the top-up block's visual evidence is kept, and each block reorders only itself", async () => {
        const challenge = makeChallenge();
        const photos = ['c1', 'c2', 'r1', 'r2', 'r3'].map((id, n) => photo(id, ['Pink'], { upload_date: 9000 - n }));
        const { scored, chosenIds } = buildChosenCandidates(challenge, photos, {
            chosen: { ids: ['c1', 'c2'], inOrder: false, only: false },
        });
        // Each block's model run sees only its own photos and confirms its first one.
        const seen: string[][] = [];
        const rankVisually = jest.fn(
            async (
                _c: unknown,
                ids: string[],
                _e: unknown,
                want: number,
                options?: { onVisualEvidence?: (accepted: Set<string>) => void },
            ) => {
                seen.push([...ids].sort());
                options?.onVisualEvidence?.(new Set([ids[0]]));
                return ids.slice(0, want);
            },
        );
        const verified = await verifyFillPick(
            challenge,
            'token',
            scored,
            photos,
            ['c1', 'r1'],
            null,
            invalid({ logger: makeLog().logger, rankVisually }),
            chosenIds,
        );
        expect(verified.picked).toEqual(['c1', 'r1']);
        expect([...(verified.visualEvidence as Set<string>)]).toEqual(['r1']);
        // Two runs, one per block, and a chosen photo never competes with a top-up photo.
        expect(seen).toHaveLength(2);
        expect(seen[0].every((id) => id.startsWith('c'))).toBe(true);
        expect(seen[1].every((id) => id.startsWith('r'))).toBe(true);
    });

    test('a top-up photo is judged by its own evidence when the model abstains on that block', async () => {
        const challenge = makeChallenge({ title: 'Dogs' });
        const candidate = (id: string, semantic: number) =>
            invalid<ScoredCandidate>({ id, photo: photo(id, ['Car']), semantic, semanticSupport: 1, score: 0 });
        const scored = [candidate('c1', 0), candidate('c2', 0), candidate('r1', 0.6), candidate('r2', 0)];
        const chosenIds = new Set(['c1', 'c2']);
        // The chosen block is re-ranked and its first photo accepted; the model abstains on the top-up block.
        const rankVisually = jest.fn(
            async (
                _c: unknown,
                ids: string[],
                _e: unknown,
                want: number,
                options?: { onVisualEvidence?: (accepted: Set<string>) => void },
            ) => {
                if (ids[0].startsWith('c')) options?.onVisualEvidence?.(new Set([ids[0]]));
                return ids.slice(0, want);
            },
        );
        const ledger = createMemoryEntryAgeLedger();
        const { logger, lines } = makeLog();
        const deps = invalid<RankDeps & FillDeps>({ logger, rankVisually, entryAges: ledger });
        const picked = ['c1', 'r1', 'r2'];
        const verified = await verifyFillPick(challenge, 'token', scored, [], picked, null, deps, chosenIds);
        expect(rankVisually).toHaveBeenCalledTimes(2);
        expect(verified.visualEvidence).toBeNull();
        // The theme read inside awaits the lexicon, so the record call must be
        // awaited before the ledger can be judged.
        await recordUncertainSubmission({
            challenge,
            label: 'autoSubmit',
            scored,
            picked: verified.picked,
            visualEvidence: verified.visualEvidence,
            ignoreWords: null,
            chosenIds,
            deps,
        });
        // The semantic match stands, the unmatched top-up photo is doubtful, a chosen photo never is.
        expect(ledger.isUncertain(challenge.id, 'r1')).toBe(false);
        expect(ledger.isUncertain(challenge.id, 'r2')).toBe(true);
        expect(ledger.isUncertain(challenge.id, 'c1')).toBe(false);
        expect(lines.warning).toEqual([expect.stringContaining('photo r2 no subject match')]);
    });

    test('an empty chosen set behaves exactly like no list, evidence and uncertainty included', async () => {
        const run = async (chosen: string[]) => {
            forgetChosenPhotosMemory();
            const ledger = createMemoryEntryAgeLedger();
            const challenge = makeChallenge({ title: 'Dogs' });
            const deps = makeDeps({
                library: [photo('car', ['Car'])],
                settings: { chosen },
                extra: { entryAges: ledger },
            });
            // The model confirms the subject, so the photo is not doubtful.
            deps.rankVisually.mockImplementation(async (_c, ids, _e, want, options) => {
                options?.onVisualEvidence?.(new Set(ids.slice(0, want)));
                return ids.slice(0, want);
            });
            expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
            return {
                submitted: submittedIds(deps),
                modelRuns: deps.rankVisually.mock.calls.length,
                uncertain: ledger.isUncertain(challenge.id, 'car'),
            };
        };
        const none = await run([]);
        // A list none of whose photos can be entered has an empty chosen block: the same outcome.
        expect(await run(['ghost'])).toEqual(none);
        expect(none).toEqual({ submitted: [['car']], modelRuns: 1, uncertain: false });
    });

    test('verifyFillPick leaves a chosen block in list order alone even when it has more photos than slots', async () => {
        const challenge = makeChallenge();
        const photos = ['c1', 'c2', 'c3', 'r1'].map((id, n) => photo(id, ['Pink'], { upload_date: 9000 - n }));
        const { scored, chosenIds } = buildChosenCandidates(challenge, photos, {
            chosen: { ids: ['c3', 'c1', 'c2'], inOrder: true, only: false },
        });
        const run = async (inOrder: boolean) => {
            const seen: string[][] = [];
            const rankVisually = jest.fn(async (_c: unknown, ids: string[], _e: unknown, want: number) => {
                seen.push([...ids]);
                return ids.slice(0, want);
            });
            const verified = await verifyFillPick(
                challenge,
                'token',
                scored,
                photos,
                ['c3', 'r1'],
                null,
                invalid({ logger: makeLog().logger, rankVisually }),
                chosenIds,
                inOrder,
            );
            return { picked: verified.picked, seen };
        };
        const ordered = await run(true);
        expect(ordered.picked).toEqual(['c3', 'r1']);
        expect(ordered.seen.flat().some((id) => id.startsWith('c'))).toBe(false);
        // The ranked mode asks the model about the three-photo chosen block for its one slot.
        expect((await run(false)).seen.flat()).toEqual(expect.arrayContaining(['c1', 'c2', 'c3']));
    });

    test('verifyFillPick treats an empty chosen set as no list: the one block is re-ranked even when it fills its slots', async () => {
        const challenge = makeChallenge();
        const photos = [photo('a'), photo('b')];
        const { scored } = buildChosenCandidates(challenge, photos, {});
        const rankVisually = jest.fn(async (_c: unknown, ids: string[], _e: unknown, want: number) =>
            ids.slice(0, want),
        );
        const deps = invalid<RankDeps>({ logger: makeLog().logger, rankVisually });
        await verifyFillPick(challenge, 'token', scored, photos, ['a', 'b'], null, deps, new Set());
        await verifyFillPick(challenge, 'token', scored, photos, ['a', 'b'], null, deps, null);
        expect(rankVisually).toHaveBeenCalledTimes(2);
    });

    test('with Only on and Submit Even Without a Tag Match on, the tag check relaxes on the chosen photos alone', async () => {
        const deps = makeDeps({
            library: [photo('theme-a', ['Pink']), photo('car', ['Car'])],
            settings: { chosen: ['car'], only: true, must: ['Pink'], submitWithoutTagMatch: true },
        });
        // theme-a fits the tags but is not chosen; car does not fit them, yet it is the only candidate
        // and so the relaxation applies to it alone: it is entered, theme-a never is.
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['car']]);
    });

    test('a chosen photo is never marked uncertain, however off-theme it is', async () => {
        for (const [chosen, uncertain] of [
            [['car'], false],
            [[], true],
        ] as const) {
            forgetChosenPhotosMemory();
            const ledger = createMemoryEntryAgeLedger();
            const challenge = makeChallenge({ title: 'Dogs' });
            const deps = makeDeps({
                library: [photo('car', ['Car'])],
                settings: { chosen: [...chosen] },
                extra: { entryAges: ledger },
            });
            // Dogs: the title search finds nothing, so the unfiltered read supplies the library.
            expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
            expect(ledger.isUncertain(challenge.id, 'car')).toBe(uncertain);
        }
    });

    test('a rejected submit refuses only the remembered photo it used — for that challenge only', async () => {
        const { logger } = makeLog();
        const other = buildChallenge({ id: 'c2', member: { ranking: { entries: [] } } });
        await resolveMissingChosen({
            challenge: other,
            token: 'tok',
            ids: ['car'],
            eligible: [],
            wantCount: 1,
            allowWalk: true,
            deps: {
                getEligiblePhotosWalk: jest.fn(async () => ({
                    items: [photo('car', ['Car'])],
                    truncated: false,
                    nextStart: 1,
                })),
                logger,
            },
            label: 'autoSubmit',
        });
        // Newest first, so the scorer's last tie-break puts the car ahead of the dog.
        const full = [photo('theme-a'), photo('car', ['Car'], { upload_date: 9500 }), photo('dog', ['Dog'])];
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: full,
            settings: { chosen: ['car', 'dog'] },
        });
        deps.submitToChallenge.mockResolvedValue(invalid({ ok: false, raw: { success: false } }));
        const challenge = makeChallenge();
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('error');
        // The photo that was submitted is refused; the other one found by the same walk is kept.
        expect(await recalled(challenge, ['car', 'dog'])).toEqual(['dog']);
        expect(await recalled(other, ['car'])).toEqual(['car']);
        // A submit that got no answer teaches nothing: the photo it used stays found.
        deps.submitToChallenge.mockRejectedValue(new Error('boom'));
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('error');
        expect(await recalled(challenge, ['car', 'dog'])).toEqual(['dog']);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
    });

    describe('after a failed submit', () => {
        const run = async (fail: (deps: ReturnType<typeof makeDeps>) => void, passes: number, clockAt?: number[]) => {
            forgetChosenPhotosMemory();
            const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
            const deps = makeDeps({
                library: [photo('theme-a')],
                walkItems: [photo('theme-a'), photo('car', ['Car'])],
                settings: { chosen: ['car'] },
            });
            fail(deps);
            const challenge = makeChallenge();
            for (let pass = 0; pass < passes; pass++) {
                if (clockAt) clock.mockReturnValue(5_000_000 + clockAt[pass] * 60_000);
                expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('error');
            }
            return deps;
        };

        test.each([
            [
                'threw',
                (deps: ReturnType<typeof makeDeps>) => deps.submitToChallenge.mockRejectedValue(new Error('timeout')),
            ],
            [
                'got no body',
                (deps: ReturnType<typeof makeDeps>) =>
                    deps.submitToChallenge.mockResolvedValue(invalid({ ok: false, raw: null })),
            ],
        ])('a submit that %s teaches nothing: the photo stays found and no pass walks again', async (_name, fail) => {
            const deps = await run(fail, 5);
            expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
            // Every pass submitted the remembered photo.
            expect(submittedIds(deps)).toEqual(Array(5).fill(['car']));
        });

        test.each([
            ['an error body with no success field', { error: 'photo not allowed' }],
            ['an empty body', {}],
        ])("%s is the server's answer too: the photo is held back", async (_name, raw) => {
            const deps = await run(
                (d) => d.submitToChallenge.mockResolvedValue(invalid({ ok: false, raw })),
                2,
                [0, 1],
            );
            // The second pass submits the top-up and does not look the refused photo up again.
            expect(submittedIds(deps)).toEqual([['car'], ['theme-a']]);
        });

        test('a server refusal holds the remembered photo back for ten minutes only', async () => {
            const refuse = (deps: ReturnType<typeof makeDeps>) =>
                deps.submitToChallenge.mockResolvedValue(invalid({ ok: false, raw: { success: false } }));
            // Pass 1 walks and submits the car (refused), passes 2 and 3 submit the top-up and do
            // not look the car up again; once ten minutes have passed it is looked up once more.
            const deps = await run(refuse, 4, [0, 1, 9, 11]);
            expect(submittedIds(deps)).toEqual([['car'], ['theme-a'], ['theme-a'], ['car']]);
            expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
        });
    });

    test('a known id put back as unresolved keeps the back-off count; only a never-seen id starts it over', async () => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
        const deps = makeDeps({
            library: [photo('theme-a')],
            // Reaches "bee" but not "ant": cut short, so "ant" waits.
            walkItems: [photo('theme-a'), photo('bee', ['Bee'])],
            walkTruncated: true,
            settings: { chosen: ['ant', 'bee'], only: true },
        });
        const challenge = makeChallenge();
        const min = 60_000;
        const at = async (minutes: number) => {
            clock.mockReturnValue(5_000_000 + minutes * min);
            await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
            return deps.getEligiblePhotosWalk.mock.calls.length;
        };
        expect(await at(0)).toBe(1); // wait: 5 minutes
        // The outcomes (and "bee") expire after the TTL; "bee" is unresolved again, and known.
        expect(await at(31)).toBe(2); // wait: 10 minutes, not 5 — the count was kept
        expect(await at(36)).toBe(2);
        expect(await at(41)).toBe(3);
        // A genuinely new id is looked up at once, and the count starts over (wait: 5 minutes).
        deps.settings.getEffectiveSetting.mockImplementation(
            (key: string) =>
                ({ autoSubmit: true, chosenPhotos: ['ant', 'bee', 'cat'], chosenPhotosOnly: true })[key] ??
                (key === 'autoSubmitSchedule' ? [{ count: 4, seconds: 600 }] : null),
        );
        expect(await at(42)).toBe(4);
        expect(await at(46)).toBe(4);
        expect(await at(47)).toBe(5);
    });

    test('two rejections of the same photo cause only one walk', async () => {
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a'), photo('car', ['Car'])],
            settings: { chosen: ['car'] },
        });
        deps.submitToChallenge.mockResolvedValue(invalid({ ok: false, raw: { success: false } }));
        const challenge = makeChallenge();
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('error');
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('error');
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        // The first attempt submitted the chosen photo, the second a top-up: the refused one is not retried.
        expect(submittedIds(deps)).toEqual([['car'], ['theme-a']]);
    });

    test('a submitted chosen photo does not hide the next found one from the emergency probe', async () => {
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a'), photo('car', ['Car']), photo('dog', ['Dog'])],
            settings: { chosen: ['car', 'dog'] },
        });
        const challenge = makeChallenge({ entries: [], closeIn: 200 });
        // The staggered path walks once and submits one of the two chosen photos.
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        const [first] = submittedIds(deps)[0];
        const remaining = first === 'car' ? 'dog' : 'car';
        // Emergency fill may not walk: it still sees the photo the first walk found.
        deps.settings.getEffectiveSetting.mockImplementation(
            (key: string) =>
                ({ autoSubmit: false, chosenPhotos: ['car', 'dog'], chosenPhotosOnly: false, emergencySubmit: 300 })[
                    key
                ] ?? null,
        );
        expect(await maybeEmergencyFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        expect(submittedIds(deps)[1][0]).toBe(remaining);
    });
});

describe('the uncertain-submission record on a letter challenge', () => {
    const entry = (labels: string[]) =>
        invalid<ScoredCandidate>({ id: 'p1', photo: photo('p1', labels), semantic: 0, semanticSupport: 0, score: 0 });
    const run = async (title: string, labels: string[], visualEvidence: Set<string> | null = null) => {
        const ledger = createMemoryEntryAgeLedger();
        const challenge = makeChallenge({ title });
        await recordUncertainSubmission({
            challenge,
            label: 'autoSubmit',
            scored: [entry(labels)],
            picked: ['p1'],
            visualEvidence,
            ignoreWords: null,
            chosenIds: null,
            deps: invalid<RankDeps & FillDeps>({ logger: makeLog().logger, entryAges: ledger }),
        });
        return ledger.isUncertain(challenge.id, 'p1');
    };

    test('a description-only letter rule does not make a matching label subject evidence', async () => {
        const ledger = createMemoryEntryAgeLedger();
        const challenge = {
            ...makeChallenge({ title: 'All About E' }),
            url: 'all-about-e10',
            welcome_message: 'Share photos of birds that start with the letter E',
        };
        await recordUncertainSubmission({
            challenge,
            label: 'autoSubmit',
            scored: [entry(['Elephant'])],
            picked: ['p1'],
            visualEvidence: null,
            ignoreWords: null,
            chosenIds: null,
            deps: invalid<RankDeps & FillDeps>({ logger: makeLog().logger, entryAges: ledger }),
        });
        expect(ledger.isUncertain(challenge.id, 'p1')).toBe(true);
    });

    test('when the letter is the title only subject, a matching label is evidence', async () => {
        expect(await run('The Letter "S"', ['Sun'])).toBe(false);
        expect(await run('Letter S', ['Sun'])).toBe(false);
        expect(await run('Begins With L', ['Lion'])).toBe(false);
        // The negation is read first, so the positive title is "Letter S: " alone.
        expect(await run('Letter S: No People', ['Sun'])).toBe(false);
    });

    test('a title that still names a subject keeps the old evidence rules', async () => {
        // "A is for Apple": an A-label with no apple evidence stays marked,
        // whether the visual check rejected the photo or abstained.
        expect(await run('A is for Apple', ['Apricot'])).toBe(true);
        expect(await run('A is for Apple', ['Apricot'], new Set())).toBe(true);
        // A fallback pick without a letter label is still marked.
        expect(await run('The Letter "S"', ['Dog'])).toBe(true);
        // So is an S-label on a letter title with another subject word: the
        // whole-title gate keeps these picks conservative.
        expect(await run('Snakes: Starting With S', ['Sun'])).toBe(true);
        expect(await run('Color Hunt: The Letter S', ['Sun'])).toBe(true);
    });

    test('the whole-title gate, pinned title by title', async () => {
        // The gate reads the whole stripped title, not the subject tail:
        // "challenge" is boilerplate (a stopword), so 'Letter S - Challenge' is
        // exempt, while "hours" and the Color Hunt words still name something.
        // Format words such as "hours" count as leftover words on purpose, so
        // the spend gate stays conservative.
        expect(await run('The Letter "S"', ['Sun'])).toBe(false);
        expect(await run('Letter S - Challenge', ['Sun'])).toBe(false);
        expect(await run('Letter S - 10 Hours', ['Sun'])).toBe(true);
    });

    test('a fallback pick on a letter-only title keeps the plain reason', async () => {
        const ledger = createMemoryEntryAgeLedger();
        const { logger, lines } = makeLog();
        const challenge = makeChallenge({ title: 'The Letter "S"' });
        await recordUncertainSubmission({
            challenge,
            label: 'autoSubmit',
            scored: [entry(['Dog'])],
            picked: ['p1'],
            visualEvidence: null,
            ignoreWords: null,
            chosenIds: null,
            deps: invalid<RankDeps & FillDeps>({ logger, entryAges: ledger }),
        });
        expect(ledger.isUncertain(challenge.id, 'p1')).toBe(true);
        const warning = lines.warning[0];
        expect(warning).toContain('no subject match');
        expect(warning).not.toContain('the title also names');
    });

    test('a letter title with leftover words names them in the warning reason', async () => {
        const ledger = createMemoryEntryAgeLedger();
        const { logger, lines } = makeLog();
        const challenge = makeChallenge({ title: 'Color Hunt: The Letter S' });
        await recordUncertainSubmission({
            challenge,
            label: 'autoSubmit',
            scored: [entry(['Sun'])],
            picked: ['p1'],
            visualEvidence: null,
            ignoreWords: null,
            chosenIds: null,
            deps: invalid<RankDeps & FillDeps>({ logger, entryAges: ledger }),
        });
        expect(ledger.isUncertain(challenge.id, 'p1')).toBe(true);
        expect(lines.warning).toEqual([
            expect.stringContaining('no subject match (the title also names "color", "hunt")'),
        ]);
    });
});

describe('looking for a chosen photo the themed fetch missed', () => {
    const car = photo('car', ['Car']);

    test('the lookup is remembered: not repeated within the memo, repeated once the entry count changes', async () => {
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a')], // the chosen photo is not in the library at all
            settings: { chosen: ['car'], only: true },
        });
        const challenge = makeChallenge();
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('skipped');
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('skipped');
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);

        // An entry was added elsewhere: the answer may have changed.
        reflectNewEntry(challenge, 'someone');
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
    });

    test('the memo expires after its lifetime', async () => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
        const deps = makeDeps({ library: [photo('theme-a')], settings: { chosen: ['car'], only: true } });
        const challenge = makeChallenge();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        clock.mockReturnValue(5_000_000 + 31 * 60_000);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
    });

    test('a walk that was cut short never records "not found"; it is only retried after a pause', async () => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a')],
            walkTruncated: true,
            settings: { chosen: ['car'], only: true },
        });
        const challenge = makeChallenge();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        // Unresolved, but not walked again straight away.
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        clock.mockReturnValue(5_000_000 + 6 * 60_000);
        // The photo turns up once the walk reaches it.
        deps.getEligiblePhotosWalk.mockResolvedValue({ items: [photo('theme-a'), car], truncated: true, nextStart: 2 });
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
        expect(submittedIds(deps)).toEqual([['car']]);
    });

    test('the page-cap flag expires with the memo: lastWalkStoppedAtPageCap reads false after the TTL', async () => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
        const deps = {
            logger: makeLog().logger,
            getEligiblePhotosWalk: jest.fn(async () => ({
                items: [photo('theme-a')],
                truncated: true,
                nextStart: 1,
                stop: 'page-cap' as const,
            })),
        };
        const challenge = makeChallenge();
        await resolveMissingChosen({
            challenge,
            token: 'tok',
            ids: ['car'],
            eligible: [],
            wantCount: 1,
            allowWalk: true,
            deps,
            label: 'autoSubmit',
        });
        expect(lastWalkStoppedAtPageCap(challenge)).toBe(true);
        // One TTL later the whole memo is a fresh answer, the page-cap flag included.
        clock.mockReturnValue(5_000_000 + 30 * 60_000);
        expect(lastWalkStoppedAtPageCap(challenge)).toBe(false);
    });

    test('the pause after a cut-short walk doubles each time, up to an hour', async () => {
        const start = 5_000_000;
        const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a')],
            walkTruncated: true,
            settings: { chosen: ['car'], only: true },
        });
        const challenge = makeChallenge();
        const min = 60_000;
        // Each wait is measured from the walk before it: 5, 10, 20, 40, then 60 (capped), 60.
        let walks = 0;
        let at = start;
        for (const wait of [5, 10, 20, 40, 60, 60]) {
            clock.mockReturnValue(at);
            await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
            expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(++walks);
            // One minute short of the wait: no walk.
            clock.mockReturnValue(at + wait * min - min);
            await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
            expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(walks);
            at += wait * min;
        }
    });

    test('a newly chosen photo is not made to wait out the pause set for older ones', async () => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a')],
            walkTruncated: true,
            settings: { chosen: ['car'], only: true },
        });
        const challenge = makeChallenge();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);

        // The user adds a photo the (still cut short) walk can reach: it is looked for at once.
        const dog = photo('dog', ['Dog']);
        deps.settings.getEffectiveSetting.mockImplementation(
            (key: string) =>
                ({
                    autoSubmit: true,
                    chosenPhotos: ['car', 'dog'],
                    chosenPhotosOnly: true,
                    submitWithoutTagMatch: true,
                })[key] ?? (key === 'autoSubmitSchedule' ? [{ count: 4, seconds: 600 }] : null),
        );
        deps.getEligiblePhotosWalk.mockResolvedValue({ items: [photo('theme-a'), dog], truncated: true, nextStart: 2 });
        clock.mockReturnValue(5_000_001);
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
        expect(submittedIds(deps)).toEqual([['dog']]);
        // The ids already covered by the pause still wait: the unreached "car" is not walked for again.
        reflectNewEntry(challenge, 'dog');
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
    });

    test('a walk that throws waits like one that was cut short', async () => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
        const deps = makeDeps({ library: [photo('theme-a')], settings: { chosen: ['car'], only: true } });
        deps.getEligiblePhotosWalk.mockRejectedValue(new Error('library down'));
        const challenge = makeChallenge();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        clock.mockReturnValue(5_000_000 + 4 * 60_000);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        clock.mockReturnValue(5_000_000 + 5 * 60_000);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
        // ...and the second failure doubles the pause (10 minutes).
        clock.mockReturnValue(5_000_000 + 14 * 60_000);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
    });

    test('the pause starts over once a walk reaches every unresolved photo', async () => {
        const clock = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a')],
            walkTruncated: true,
            settings: { chosen: ['car'], only: true },
        });
        const challenge = makeChallenge();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        clock.mockReturnValue(5_000_000 + 5 * 60_000);
        deps.getEligiblePhotosWalk.mockResolvedValue({ items: [photo('theme-a')], truncated: false, nextStart: 1 });
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
        // Complete: the id is "not found" and stays so, however much later within the memo.
        clock.mockReturnValue(5_000_000 + 6 * 60_000);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
    });

    test('a changed entry count drops only the negative outcomes, a found photo stays', async () => {
        const walk = jest.fn(async () => ({ items: [car], truncated: false, nextStart: 1 }));
        const { logger } = makeLog();
        const challenge = makeChallenge();
        const lookup = async () =>
            resolveMissingChosen({
                challenge,
                token: 'tok',
                ids: ['car', 'gone'],
                eligible: [],
                wantCount: 2,
                allowWalk: true,
                deps: { getEligiblePhotosWalk: walk, logger },
                label: 'autoSubmit',
            });
        expect((await lookup()).map((p) => p.id)).toEqual(['car']);
        reflectNewEntry(challenge, 'someone');
        // "gone" is asked about again (one more walk); "car" is kept without being asked.
        expect((await lookup()).map((p) => p.id)).toEqual(['car']);
        expect(walk).toHaveBeenCalledTimes(2);
    });

    test('a chosen photo the server refuses is remembered as refused and never submitted', async () => {
        const refused = { ...car, permission: { allowed: false, message: 'used elsewhere' } };
        const { logger, lines } = makeLog();
        const deps = makeDeps({
            logger,
            library: [photo('theme-a')],
            walkItems: [photo('theme-a'), refused],
            settings: { chosen: ['car'] },
        });
        const challenge = makeChallenge();
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['theme-a']]);
        expect(lines.info.some((m) => m.includes('0 found, 1 not allowed here'))).toBe(true);
    });

    test('no lookup when the fetch already read the whole library, or when the dependency is absent', async () => {
        // Nothing themed matches, so the fetch falls back to the unfiltered walk itself.
        const deps = makeDeps({ library: [photo('theme-a')], settings: { chosen: ['car'] } });
        deps.getEligiblePhotos = jest.fn(async (_id, _token, options = {}) =>
            options.search ? [] : [photo('theme-a', ['Rock'])],
        );
        await maybeAutoFillChallenge(makeChallenge({ title: 'Dogs' }), 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();

        const without = makeDeps({ settings: { chosen: ['car'] } });
        delete (without as { getEligiblePhotosWalk?: unknown }).getEligiblePhotosWalk;
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, without)).toBe('submitted');
        expect(submittedIds(without)).toEqual([['theme-a']]);
    });

    test('a walk that throws is logged and the fill carries on without the chosen photo', async () => {
        const { logger, lines } = makeLog();
        const deps = makeDeps({ logger, library: [photo('theme-a')], settings: { chosen: ['car'] } });
        deps.getEligiblePhotosWalk.mockRejectedValue(new Error('network down'));
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(lines.debug.some((m) => m.includes('could not look for your chosen photos: network down'))).toBe(true);
    });

    test('a walk that rejects with nothing is still reported', async () => {
        const { logger, lines } = makeLog();
        const deps = makeDeps({ logger, library: [photo('theme-a')], settings: { chosen: ['car'] } });
        deps.getEligiblePhotosWalk.mockRejectedValue(null);
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        expect(lines.debug.some((m) => m.endsWith('could not look for your chosen photos: null'))).toBe(true);
    });

    test('the memo and the skip log are bounded', async () => {
        const { logger } = makeLog();
        const walkDeps = {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: [], truncated: false, nextStart: 0 })),
            logger,
        };
        // More challenges than the memo holds: the oldest answers are dropped, never an error.
        for (let i = 0; i < 70; i++) {
            const challenge = buildChallenge({ id: `m${i}`, member: { ranking: { entries: [] } } });
            await resolveMissingChosen({
                challenge,
                token: 'tok',
                ids: ['car'],
                eligible: [],
                wantCount: 1,
                allowWalk: true,
                deps: walkDeps,
                label: 'autoSubmit',
            });
        }
        expect(walkDeps.getEligiblePhotosWalk).toHaveBeenCalledTimes(70);
        for (let i = 0; i < 70; i++) {
            logChosenSkipOnce(logger, buildChallenge({ id: `s${i}` }), 'autoSubmit', 'none-usable');
        }
        const warnings: string[] = [];
        const spy = invalid<FillLogger>({
            withCategory: () => ({ warning: (m: string) => warnings.push(m) }),
            challengeTag: () => '[tag]',
        });
        logChosenSkipOnce(spy, buildChallenge({ id: 's69' }), 'autoSubmit', 'none-usable');
        expect(warnings).toEqual([]); // still remembered
        logChosenSkipOnce(spy, buildChallenge({ id: 's0' }), 'autoSubmit', 'none-usable');
        expect(warnings).toHaveLength(1); // the oldest was forgotten and is explained again
        // Only the oldest goes to make room, not everything: a recent one is still remembered.
        logChosenSkipOnce(spy, buildChallenge({ id: 's30' }), 'autoSubmit', 'none-usable');
        expect(warnings).toHaveLength(1);
    });

    test('the memo drops its oldest challenge at the cap, and the others keep what they know', async () => {
        const { logger } = makeLog();
        const walkDeps = {
            getEligiblePhotosWalk: jest.fn(async () => ({ items: [], truncated: false, nextStart: 0 })),
            logger,
        };
        const look = (id: string) =>
            resolveMissingChosen({
                challenge: buildChallenge({ id, member: { ranking: { entries: [] } } }),
                token: 'tok',
                ids: ['car'],
                eligible: [],
                wantCount: 1,
                allowWalk: true,
                deps: walkDeps,
                label: 'autoSubmit',
            });
        for (let i = 0; i < 65; i++) await look(`m${i}`);
        expect(walkDeps.getEligiblePhotosWalk).toHaveBeenCalledTimes(65);
        // m1 was kept through the 65th challenge (only m0 made room), m0 is walked again.
        await look('m1');
        expect(walkDeps.getEligiblePhotosWalk).toHaveBeenCalledTimes(65);
        await look('m0');
        expect(walkDeps.getEligiblePhotosWalk).toHaveBeenCalledTimes(66);
    });

    test('a skip that follows a walk finding chosen photos missing from the library says so', async () => {
        const { logger, lines } = makeLog();
        // The list names a photo this library does not hold.
        const deps = makeDeps({ logger, library: [photo('theme-a')], settings: { chosen: ['car'], only: true } });
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        const skips = lines.warning.filter((m) => m.includes('skipped [Challenge c1]'));
        expect(skips).toHaveLength(1);
        expect(skips[0]).toContain('Some left your library');
    });

    test('a skip for a photo that is in the library but not allowed there has no such hint', async () => {
        const { logger, lines } = makeLog();
        const refused = photo('car', ['Car'], { permission: { allowed: false, message: 'used elsewhere' } });
        const deps = makeDeps({
            logger,
            library: [photo('theme-a')],
            walkItems: [photo('theme-a'), refused],
            settings: { chosen: ['car'], only: true },
        });
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        const skips = lines.warning.filter((m) => m.includes('skipped [Challenge c1]'));
        expect(skips).toHaveLength(1);
        expect(skips[0]).not.toContain('no longer in your library');
    });

    test('a skip with no walk behind it has no hint, and one that gains it is explained again', async () => {
        const { logger, lines } = makeLog();
        const challenge = buildChallenge({ id: 'h1', member: { ranking: { entries: [] } } });
        logChosenSkipOnce(logger, challenge, 'autoSubmit', 'none-usable');
        logChosenSkipOnce(logger, challenge, 'autoSubmit', 'none-usable');
        expect(lines.warning).toHaveLength(1);
        expect(lines.warning[0]).not.toContain('left your library');
        // A walk then finds the chosen photo missing from the library.
        await resolveMissingChosen({
            challenge,
            token: 'tok',
            ids: ['car'],
            eligible: [],
            wantCount: 1,
            allowWalk: true,
            deps: {
                getEligiblePhotosWalk: jest.fn(async () => ({ items: [], truncated: false, nextStart: 0 })),
                logger,
            },
            label: 'autoSubmit',
        });
        logChosenSkipOnce(logger, challenge, 'autoSubmit', 'none-usable');
        logChosenSkipOnce(logger, challenge, 'autoSubmit', 'none-usable');
        expect(lines.warning).toHaveLength(2);
        expect(lines.warning[1]).toContain('left your library');
    });

    test('scores for a found photo are merged into scores that already exist, or stand alone', async () => {
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a'), photo('car', ['Car'])],
            settings: { chosen: ['car'] },
        });
        deps.getSemanticScores
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(invalid(new Map([['car', { score: 0.9, support: 2 }]])));
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['car']]);
    });

    test('a found photo is scored with the semantic scorer and never searched when enough are usable', async () => {
        const deps = makeDeps({
            library: [photo('theme-a')],
            walkItems: [photo('theme-a'), car],
            settings: { chosen: ['car'] },
        });
        // With an existing score map the found photo's scores are merged into it.
        deps.getSemanticScores.mockResolvedValue(invalid(new Map([['theme-a', { score: 0.9, support: 1 }]])));
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        expect(deps.getSemanticScores).toHaveBeenCalledTimes(2);
        expect(submittedIds(deps)).toEqual([['car']]);

        // Enough usable chosen photos for the slots wanted: no lookup for the rest.
        const enough = makeDeps({ settings: { chosen: ['theme-a', 'car'] } });
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, enough);
        expect(enough.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });

    test('in list order a missing photo is looked up while fewer usable ones stand before it than slots are wanted', async () => {
        const lookup = async (ids: string[], wantCount: number, inOrder: boolean) => {
            forgetChosenPhotosMemory();
            const getEligiblePhotosWalk = jest.fn(async () => ({ items: [car], truncated: false, nextStart: 1 }));
            const found = await resolveMissingChosen({
                challenge: makeChallenge(),
                token: 'tok',
                ids,
                eligible: [photo('x'), photo('y')],
                wantCount,
                allowWalk: true,
                inOrder,
                deps: { getEligiblePhotosWalk, logger: makeLog().logger },
                label: 'autoSubmit',
            });
            return { walked: getEligiblePhotosWalk.mock.calls.length, found: found.map((p) => p.id) };
        };
        // The car is listed first: one usable photo behind it does not make the lookup unnecessary.
        expect(await lookup(['car', 'x'], 1, true)).toEqual({ walked: 1, found: ['car'] });
        expect(await lookup(['car', 'x'], 1, false)).toEqual({ walked: 0, found: [] });
        // Enough usable photos stand before it, however many slots are wanted behind them.
        expect(await lookup(['x', 'car'], 1, true)).toEqual({ walked: 0, found: [] });
        expect(await lookup(['x', 'y', 'car'], 2, true)).toEqual({ walked: 0, found: [] });
        expect(await lookup(['x', 'car', 'y'], 2, true)).toEqual({ walked: 1, found: ['car'] });
    });

    test('resolveMissingChosen only returns the matching chosen records', async () => {
        const { logger } = makeLog();
        const challenge = makeChallenge();
        const walked = [photo('theme-a'), car, photo('other', ['Car'])];
        const found = await resolveMissingChosen({
            challenge,
            token: 'tok',
            ids: ['car', 'gone'],
            eligible: [photo('theme-a')],
            wantCount: 2,
            allowWalk: true,
            deps: {
                getEligiblePhotosWalk: jest.fn(async () => ({
                    items: walked,
                    truncated: false,
                    nextStart: walked.length,
                })),
                logger,
            },
            label: 'join',
        });
        expect(found.map((p) => p.id)).toEqual(['car']);
        expect(await recalled(challenge, ['car', 'gone'])).toEqual(['car']);
    });
});

describe('chosen photos in the order they were picked', () => {
    // Three orders that all differ: the library lists them eligible-first as [pink, both, car, extra],
    // the user picked [car, pink, both], and the scorer ranks both > pink > car.
    const library = () => [
        photo('pink', ['Pink']),
        photo('both', ['Pink', 'Nature']),
        photo('car', ['Car']),
        photo('extra', ['Car']),
    ];
    const picked = ['car', 'pink', 'both'];

    test('are entered in list order, however the scorer would rank them; the top-up still follows the scorer', async () => {
        const challenge = () => makeChallenge({ title: 'Pink In Nature' });
        const deps = makeDeps({ library: library(), settings: { chosen: ['car', 'pink'], inOrder: true } });
        // Three free slots: the two chosen photos, then the best of the rest by the scorer.
        expect(await fillChallengeNow(challenge(), 'tok', 'all', deps)).toEqual(
            expect.objectContaining({ success: true }),
        );
        expect(submittedIds(deps)).toEqual([['car', 'pink', 'both']]);

        const ranked = makeDeps({ library: library(), settings: { chosen: ['car', 'pink'] } });
        expect(await fillChallengeNow(challenge(), 'tok', 'all', ranked)).toEqual(
            expect.objectContaining({ success: true }),
        );
        // Setting off: exactly as before — the scorer orders the chosen block.
        expect(submittedIds(ranked)).toEqual([['pink', 'car', 'both']]);
    });

    test('the visual re-rank cannot reorder the chosen block', async () => {
        const reverse = async (_c: unknown, ids: string[], _e: unknown, want: number) =>
            ids.slice().reverse().slice(0, want);
        const deps = makeDeps({ library: library(), settings: { chosen: picked, inOrder: true } });
        deps.rankVisually.mockImplementation(reverse);
        // One slot per staggered cycle, three chosen photos: the model would be asked to choose among them.
        expect(await maybeAutoFillChallenge(makeChallenge({ maxSubmits: 3 }), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['car']]);
        expect(deps.rankVisually.mock.calls.flatMap(([, ids]) => ids)).not.toEqual(expect.arrayContaining(['pink']));
    });

    test('without the setting the same visual re-rank does reorder the chosen block', async () => {
        const reverse = async (_c: unknown, ids: string[], _e: unknown, want: number) =>
            ids.slice().reverse().slice(0, want);
        const deps = makeDeps({ library: library(), settings: { chosen: picked } });
        deps.rankVisually.mockImplementation(reverse);
        expect(await maybeAutoFillChallenge(makeChallenge({ maxSubmits: 3 }), 'tok', NOW, deps)).toBe('submitted');
        expect(deps.rankVisually.mock.calls.flatMap(([, ids]) => ids)).toEqual(expect.arrayContaining(['pink']));
    });

    test('a photo that is entered, missing from the library or not allowed is skipped for the next one in the list', async () => {
        const blocked = photo('blocked', ['Pink'], { permission: { allowed: false, message: 'used' } });
        const deps = makeDeps({
            library: [blocked, ...library(), photo('entered', ['Pink'])],
            walkItems: [blocked, ...library()],
            settings: { chosen: ['entered', 'gone', 'blocked', 'car', 'pink'], inOrder: true },
        });
        const challenge = makeChallenge({ entries: [{ id: 'entered' }], maxSubmits: 3 });
        expect(await fillChallengeNow(challenge, 'tok', 'all', deps)).toEqual(
            expect.objectContaining({ success: true }),
        );
        expect(submittedIds(deps)).toEqual([['car', 'pink']]);
    });

    test('a photo the server refuses is skipped by the next attempt, which goes on down the list', async () => {
        // 'car' is off theme: the lookup finds it, and it heads the list. The server refuses it.
        const deps = makeDeps({
            library: [photo('pink', ['Pink']), photo('both', ['Pink', 'Nature'])],
            walkItems: [photo('pink', ['Pink']), photo('both', ['Pink', 'Nature']), photo('car', ['Car'])],
            settings: { chosen: ['car', 'pink', 'both'], inOrder: true },
        });
        deps.submitToChallenge.mockResolvedValueOnce(invalid({ ok: false, raw: { success: false } }));
        const challenge = makeChallenge({ entries: [], maxSubmits: 3 });
        await fillChallengeNow(challenge, 'tok', 'one', deps);
        expect(submittedIds(deps)).toEqual([['car']]);
        // The next attempt does not try the refused photo again: it takes the next one in the list.
        await fillChallengeNow(challenge, 'tok', 'one', deps);
        expect(submittedIds(deps)).toEqual([['car'], ['pink']]);
        await fillChallengeNow(challenge, 'tok', 'one', deps);
        expect(submittedIds(deps)[2]).toEqual(['pink']);
    });

    test('a chosen photo the themed fetch missed is found by the lookup and keeps its place in the list', async () => {
        // 'car' is not on theme, so the themed search does not return it; the lookup finds it.
        const deps = makeDeps({
            library: library(),
            settings: { chosen: ['car', 'both'], inOrder: true },
        });
        deps.getEligiblePhotos.mockImplementation(async () => [
            photo('pink', ['Pink']),
            photo('both', ['Pink', 'Nature']),
        ]);
        expect(await fillChallengeNow(makeChallenge({ maxSubmits: 3 }), 'tok', 'all', deps)).toEqual(
            expect.objectContaining({ success: true }),
        );
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        expect(submittedIds(deps)[0].slice(0, 2)).toEqual(['car', 'both']);
    });

    test('the chosen photos are not enriched (they are not ranked) and the log says list order', async () => {
        // Five photos tie on theme, three are chosen and only two slots are left: off, the chosen block's
        // tie is decided on past performance (explained in the log, and the images are looked up); in
        // order, neither happens.
        const run = async (inOrder: boolean) => {
            forgetChosenPhotosMemory();
            const { logger, lines } = makeLog();
            const getImageData = jest.fn(async () => null);
            const deps = makeDeps({
                logger,
                library: [photo('a'), photo('b'), photo('c'), photo('d'), photo('e')],
                settings: { chosen: ['c', 'a', 'b'], inOrder },
                extra: { getImageData },
            });
            await fillChallengeNow(makeChallenge({ maxSubmits: 3 }), 'tok', 'all', deps);
            return {
                submitted: submittedIds(deps),
                explained: lines.warning.concat(lines.info).some((m) => m.includes('chosen on past performance')),
                listOrder: lines.info.filter((m) => m.includes('(chosen by you, in list order)')).length,
                plain: lines.info.filter((m) => m.includes('(chosen by you)')).length,
            };
        };
        expect(await run(true)).toEqual({ submitted: [['c', 'a']], explained: false, listOrder: 2, plain: 0 });
        const off = await run(false);
        expect(off.explained).toBe(true);
        expect(off.listOrder).toBe(0);
        expect(off.plain).toBe(2);
    });

    test('the top-up after the list is still explained on past performance when its tie decides a slot', async () => {
        const { logger, lines } = makeLog();
        const deps = makeDeps({
            logger,
            library: [photo('a'), photo('b'), photo('c'), photo('d')],
            settings: { chosen: ['c'], inOrder: true },
        });
        await fillChallengeNow(makeChallenge({ maxSubmits: 3 }), 'tok', 'all', deps);
        expect(submittedIds(deps)[0][0]).toBe('c');
        const explanation = lines.warning.concat(lines.info).filter((m) => m.includes('chosen on past performance'));
        expect(explanation).toHaveLength(1);
        expect(explanation[0]).not.toContain('(c,');
    });

    test('with the setting off the log keeps saying "chosen by you"', async () => {
        const { logger, lines } = makeLog();
        const deps = makeDeps({ logger, library: library(), settings: { chosen: ['car'] } });
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        expect(lines.info.some((m) => m.includes('(chosen by you) selection details'))).toBe(true);
    });

    test('Submit Only with the order on enters only chosen photos, the first of the list each cycle', async () => {
        const deps = makeDeps({ library: library(), settings: { chosen: ['car', 'pink'], inOrder: true, only: true } });
        // The staggered pass enters one photo per cycle: the first of the list, not the scorer's.
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['car']]);
    });

    test('emergency fill: the stand-down probe and the batch follow the list, and the truncation keeps the first photos in it', async () => {
        const photos = [
            photo('theme-a', ['Pink'], { upload_date: 9200 }),
            photo('theme-b', ['Pink'], { upload_date: 9100 }),
            photo('theme-c', ['Pink'], { upload_date: 9300 }),
            photo('theme-d', ['Pink'], { upload_date: 9000 }),
        ];
        const deps = makeDeps({
            library: photos,
            settings: { autoSubmit: false, chosen: ['theme-d', 'theme-b', 'theme-c'], inOrder: true },
            extra: {
                getActiveChallenges: jest.fn().mockResolvedValue({
                    challenges: [
                        {
                            id: 'c1',
                            member: {
                                boost: { state: 'LOCKED', timeout: 0 },
                                ranking: { entries: [{ id: 'm1' }, { id: 'm2' }], exposure: { exposure_factor: 100 } },
                            },
                        },
                    ],
                }),
            },
        });
        expect(await maybeEmergencyFillChallenge(makeChallenge({ entries: [], closeIn: 200 }), 'tok', NOW, deps)).toBe(
            'submitted',
        );
        // Cut to the two free slots after the live re-check: the first two of the LIST, not of the scorer (c, b).
        expect(submittedIds(deps)).toEqual([['theme-d', 'theme-b']]);
    });

    test('the stand-down probe goes by the same order', async () => {
        // Auto-fill on with Submit Only and a list: the probe asks what the staggered path would submit.
        // The schedule's only row lands inside the emergency window (T-100s), so the
        // challenge is caught up at T-200s and the probe — not the schedule — decides.
        const deps = makeDeps({
            settings: {
                autoSubmit: true,
                chosen: ['theme-b'],
                inOrder: true,
                only: true,
                schedule: [{ count: 1, seconds: 100 }],
            },
        });
        expect(await maybeEmergencyFillChallenge(makeChallenge({ entries: [], closeIn: 200 }), 'tok', NOW, deps)).toBe(
            'skipped',
        );
    });
});

describe('Submit Only Chosen Photos', () => {
    test('a challenge with no usable chosen photo is skipped, explained once, and explained again after a change', async () => {
        const { logger, lines } = makeLog();
        const deps = makeDeps({ logger, settings: { chosen: ['car'], only: true } });
        const challenge = makeChallenge();
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('skipped');
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        const skips = lines.warning.filter((m) => m.includes('skipped [Challenge c1]'));
        expect(skips).toHaveLength(1);
        expect(skips[0]).toContain('none of your chosen photos can go in there');
        expect(skips[0]).toContain('Some left your library — remove them from the list');

        // A usable chosen photo appears: submitted, and the skip state is cleared...
        deps.settings.getEffectiveSetting.mockImplementation(
            (key: string) =>
                ({ autoSubmit: true, chosenPhotos: ['theme-a'], chosenPhotosOnly: true })[key] ??
                (key === 'autoSubmitSchedule' ? [{ count: 4, seconds: 600 }] : null),
        );
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        // ...so skipping again later is explained again.
        deps.settings.getEffectiveSetting.mockImplementation(
            (key: string) =>
                ({ autoSubmit: true, chosenPhotos: ['car'], chosenPhotosOnly: true })[key] ??
                (key === 'autoSubmitSchedule' ? [{ count: 4, seconds: 600 }] : null),
        );
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        expect(lines.warning.filter((m) => m.includes('skipped [Challenge c1]'))).toHaveLength(2);
    });

    test('with every chosen photo already entered it skips without fetching anything', async () => {
        const { logger, lines } = makeLog();
        const deps = makeDeps({ logger, settings: { chosen: ['existing'], only: true } });
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('skipped');
        expect(deps.getEligiblePhotos).not.toHaveBeenCalled();
        expect(lines.warning.some((m) => m.includes('every chosen photo is already entered there'))).toBe(true);
    });

    test('with Only off and every chosen photo entered the chosen tier is skipped before any lookup', async () => {
        const deps = makeDeps({ settings: { chosen: ['existing'], only: false } });
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();
        expect(submittedIds(deps)).toEqual([['theme-a']]);
    });

    test('an empty list behaves as off', async () => {
        const deps = makeDeps({ settings: { chosen: [], only: true } });
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('submitted');
    });

    test('the hard filters decide: a chosen photo failing the must-tags skips while other photos pass', async () => {
        const deps = makeDeps({
            library: [photo('theme-a', ['Pink']), photo('car', ['Car'])],
            settings: { chosen: ['car'], only: true, must: ['Pink'], submitWithoutTagMatch: false },
        });
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('manual fill never applies it', async () => {
        const deps = makeDeps({ settings: { chosen: ['car'], only: true } });
        const result = await fillChallengeNow(makeChallenge(), 'tok', 'one', deps);
        expect(result).toEqual({ success: true, submitted: 1, skipped: 2 });
        expect(submittedIds(deps)).toEqual([['theme-a']]);
    });

    test('fill-new reports it as its own reason', async () => {
        const deps = makeDeps({ settings: { chosen: ['car'], only: true } });
        await expect(submitNewEntryForAction(makeChallenge(), 'tok', deps)).resolves.toEqual({
            ok: false,
            imageId: null,
            reason: 'no-chosen',
        });
    });
});

describe('a phase’s photo pool that has nothing to give', () => {
    const blocked = (poolBlock: PhotoPoolBlock | null, extra: SettingsSpec = {}) =>
        makeDeps({ settings: { chosen: [], only: true, poolBlock, ...extra } });

    test.each(['pool-unbound', 'pool-exhausted'] as const)(
        'fill-new answers %s and reads nothing: never another photo instead',
        async (reason) => {
            const deps = blocked(reason);
            await expect(submitNewEntryForAction(makeChallenge(), 'tok', deps)).resolves.toEqual({
                ok: false,
                imageId: null,
                reason,
            });
            expect(deps.getEligiblePhotos).not.toHaveBeenCalled();
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        },
    );

    test('the scheduled fill leaves the challenge alone', async () => {
        const deps = blocked('pool-exhausted');
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps)).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    describe('the line a blocked pick writes', () => {
        const said = (lines: ReturnType<typeof makeLog>['lines']) =>
            lines.warning.filter((m) => m.includes('photo pool'));

        test('one per challenge and reason: the scheduled fill says it once however often it is skipped', async () => {
            const { logger, lines } = makeLog();
            const deps = makeDeps({ logger, settings: { chosen: [], only: true, poolBlock: 'pool-exhausted' } });
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
            expect(said(lines)).toEqual([
                'autoSubmit: skipped [Challenge c1] — photo pool Wall has no photos left for this phase',
            ]);
            // Another challenge is its own; so is another reason.
            await maybeAutoFillChallenge(
                makeChallenge({ title: 'Other' }),
                'tok',
                NOW,
                makeDeps({ logger, settings: { poolBlock: 'pool-unbound', only: true } }),
            );
            expect(said(lines)).toHaveLength(2);
            expect(said(lines)[1]).toContain('is not saved on this account');
        });

        test('it is said again when the pool stops blocking and blocks again, and fill-new and the swap ranking say it too', async () => {
            const { logger, lines } = makeLog();
            const blockedDeps = () =>
                makeDeps({ logger, settings: { chosen: [], only: true, poolBlock: 'pool-exhausted' } });
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, blockedDeps());
            // A pool with something to give lets the fill through, which clears the memory of the line.
            expect(
                await maybeAutoFillChallenge(
                    makeChallenge(),
                    'tok',
                    NOW,
                    makeDeps({ logger, settings: { poolBlock: null } }),
                ),
            ).toBe('submitted');
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, blockedDeps());
            expect(said(lines)).toHaveLength(2);
            forgetChosenPhotosMemory();
            await submitNewEntryForAction(makeChallenge(), 'tok', blockedDeps());
            expect(lines.warning.some((m) => m.startsWith('fillNew: skipped [Challenge c1] — photo pool Wall'))).toBe(
                true,
            );
            // One line per challenge and reason, whichever path says it first: the ranking's own is a fresh start.
            forgetChosenPhotosMemory();
            await rankCandidatesForChallenge(makeChallenge(), 'tok', blockedDeps(), { enforceChosenOnly: true });
            expect(lines.warning.some((m) => m.startsWith('swap: skipped [Challenge c1] — photo pool Wall'))).toBe(
                true,
            );
        });

        test('the pool line and the chosen-photo skip line do not hide each other', async () => {
            const { logger, lines } = makeLog();
            const library = [photo('theme-a')];
            const chosenOnly = makeDeps({ logger, library, settings: { chosen: ['car'], only: true } });
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, chosenOnly);
            const blocked = makeDeps({
                logger,
                library,
                settings: { chosen: [], only: true, poolBlock: 'pool-exhausted' },
            });
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, blocked);
            expect(said(lines)).toHaveLength(1);
            expect(lines.warning.filter((m) => m.includes('none of your chosen photos'))).toHaveLength(1);
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, chosenOnly);
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, blocked);
            expect(said(lines)).toHaveLength(1);
            expect(lines.warning.filter((m) => m.includes('none of your chosen photos'))).toHaveLength(1);
        });

        test('a pool name is shown on one line, and the table of lines stays bounded', async () => {
            const { logger, lines } = makeLog();
            const view = { name: 'Wall\nline', only: true, inOrder: false, ids: [], block: 'pool-exhausted' as const };
            const deps = makeDeps({ logger, settings: { chosen: [], only: true } });
            deps.settings.getChosenPoolView = jest.fn(() => view);
            await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
            expect(said(lines)[0]).toContain('photo pool Wall line has no photos');
            for (let at = 0; at < 70; at++) {
                logPoolBlockOnce(
                    logger,
                    invalid<Challenge>({ id: `many${at}` }),
                    'autoSubmit',
                    'pool-exhausted',
                    'Wall',
                );
            }
            expect(said(lines)).toHaveLength(71);
        });

        test('a scan reads the pool and says nothing', async () => {
            const { logger, lines } = makeLog();
            const deps = makeDeps({ logger, settings: { chosen: [], only: true, poolBlock: 'pool-exhausted' } });
            await expect(
                scanFillCandidates({
                    challenge: makeChallenge(),
                    token: 'tok',
                    deps,
                    mustIncludeTags: null,
                    shouldIncludeTags: null,
                    submitWithoutTagMatch: true,
                }),
            ).resolves.toMatchObject({
                eligible: 0,
                firstReason: 'no-chosen-photo',
            });
            expect(said(lines)).toEqual([]);
        });
    });

    test('a pool with something to give, or a settings stub that knows no pools, is the normal pick', async () => {
        const open = blocked(null);
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, open)).toBe('submitted');
        const plain = makeDeps({ settings: { chosen: [] } });
        expect(plain.settings.getChosenPoolView).toBeUndefined();
        expect(await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, plain)).toBe('submitted');
    });

    test('emergency fill ignores it, as it ignores Submit Only', async () => {
        const deps = blocked('pool-exhausted', { autoSubmit: false });
        expect(await maybeEmergencyFillChallenge(makeChallenge({ entries: [], closeIn: 200 }), 'tok', NOW, deps)).toBe(
            'submitted',
        );
    });

    test('an explicit id pool (the Boost-pinned submit) is not the pool', async () => {
        const deps = blocked('pool-exhausted', { chosen: ['theme-a'] });
        const { submitPinnedEntry } = require('../../src/ts/core/services/autoFill') as typeof autoFillModule;
        await expect(submitPinnedEntry(makeChallenge(), 'tok', deps, 'theme-a')).resolves.toMatchObject({ ok: true });
    });

    test('resolveChosenPhotos: a block is Submit Only with nothing to pick; without one it resolves as ever', () => {
        const read = () => ['a'];
        expect(resolveChosenPhotos({ read, blocked: 'pool-unbound' })).toEqual({
            ids: [],
            only: true,
            inOrder: false,
            blocked: 'pool-unbound',
        });
        expect(resolveChosenPhotos({ read: (key) => (key === 'chosenPhotos' ? ['a'] : false) })).toEqual({
            ids: ['a'],
            only: false,
            inOrder: false,
        });
    });
});

describe('emergency fill', () => {
    const emergencyChallenge = (over = {}) => makeChallenge({ entries: [], closeIn: 200, ...over });

    test('ignores Only and ranks the chosen photos first', async () => {
        const deps = makeDeps({
            library: [photo('theme-a'), photo('theme-b'), photo('car', ['Car'])],
            settings: { autoSubmit: false, chosen: ['car'], only: true },
        });
        expect(await maybeEmergencyFillChallenge(emergencyChallenge(), 'tok', NOW, deps)).toBe('submitted');
        // Never walks the library near the deadline, and leaves the unfound chosen photo out.
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();
        expect(submittedIds(deps)[0]).toHaveLength(2);
        expect(submittedIds(deps)[0]).toEqual(expect.arrayContaining(['theme-a', 'theme-b']));
    });

    test('a batch cut to the free slots keeps the chosen photos at its head', async () => {
        const library = [photo('theme-a'), photo('theme-b'), photo('theme-c'), photo('theme-d')];
        const deps = makeDeps({
            library,
            settings: { autoSubmit: false, chosen: ['theme-d'] },
            extra: {
                getActiveChallenges: jest.fn().mockResolvedValue({
                    challenges: [
                        {
                            id: 'c1',
                            member: {
                                boost: { state: 'LOCKED', timeout: 0 },
                                ranking: {
                                    entries: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }],
                                    exposure: { exposure_factor: 100 },
                                },
                            },
                        },
                    ],
                }),
            },
        });
        expect(await maybeEmergencyFillChallenge(emergencyChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['theme-d']]);
    });

    test('a full batch submits the chosen photos first, then the top-ups, each block in scorer order', async () => {
        // Newest upload wins a tie, so the order inside each block is fixed.
        const library = [
            photo('theme-a', ['Pink'], { upload_date: 9200 }),
            photo('theme-b', ['Pink'], { upload_date: 9100 }),
            photo('theme-c', ['Pink'], { upload_date: 9300 }),
            photo('theme-d', ['Pink'], { upload_date: 9400 }),
        ];
        const deps = makeDeps({ library, settings: { autoSubmit: false, chosen: ['theme-c', 'theme-d'] } });
        expect(await maybeEmergencyFillChallenge(emergencyChallenge(), 'tok', NOW, deps)).toBe('submitted');
        expect(submittedIds(deps)).toEqual([['theme-d', 'theme-c', 'theme-a', 'theme-b']]);
    });

    // On-schedule at T-200s: the schedule's only row lands inside the emergency
    // window (T-100s), so the schedule is caught up and the probe decides — the
    // state these probe tests exist for.
    const caughtUp = { schedule: [{ count: 1, seconds: 100 }] };
    describe('the stand-down probe sees the chosen photos the way the staggered path would', () => {
        test('Only with nothing usable: staggered would skip, so emergency steps in', async () => {
            const deps = makeDeps({ settings: { autoSubmit: true, chosen: ['car'], only: true, ...caughtUp } });
            expect(await maybeEmergencyFillChallenge(emergencyChallenge(), 'tok', NOW, deps)).toBe('submitted');
        });

        test('Only with a usable chosen photo: staggered fills it, so emergency stands down', async () => {
            const deps = makeDeps({ settings: { autoSubmit: true, chosen: ['theme-a'], only: true, ...caughtUp } });
            expect(await maybeEmergencyFillChallenge(emergencyChallenge(), 'tok', NOW, deps)).toBe('skipped');
            expect(deps.submitToChallenge).not.toHaveBeenCalled();
        });

        test('Only with every chosen photo entered: staggered would skip, so emergency steps in', async () => {
            const deps = makeDeps({ settings: { autoSubmit: true, chosen: ['existing'], only: true, ...caughtUp } });
            expect(
                await maybeEmergencyFillChallenge(
                    emergencyChallenge({ entries: [{ id: 'existing' }] }),
                    'tok',
                    NOW,
                    deps,
                ),
            ).toBe('submitted');
        });

        test('a chosen photo only a walk can reach counts when the memo says it was found', async () => {
            const { logger } = makeLog();
            const challenge = emergencyChallenge();
            const car = photo('car', ['Car']);
            // The staggered path walked earlier and found it; emergency may not walk, only recall.
            await resolveMissingChosen({
                challenge,
                token: 'tok',
                ids: ['car'],
                eligible: [],
                wantCount: 1,
                allowWalk: true,
                deps: {
                    getEligiblePhotosWalk: jest.fn(async () => ({ items: [car], truncated: false, nextStart: 1 })),
                    logger,
                },
                label: 'autoSubmit',
            });
            const standsDown = makeDeps({ settings: { autoSubmit: true, chosen: ['car'], only: true, ...caughtUp } });
            expect(await maybeEmergencyFillChallenge(challenge, 'tok', NOW, standsDown)).toBe('skipped');

            // Not found, by contrast: emergency fill takes over.
            forgetChosenPhotosMemory();
            await resolveMissingChosen({
                challenge,
                token: 'tok',
                ids: ['car'],
                eligible: [],
                wantCount: 1,
                allowWalk: true,
                deps: {
                    getEligiblePhotosWalk: jest.fn(async () => ({ items: [], truncated: false, nextStart: 0 })),
                    logger,
                },
                label: 'autoSubmit',
            });
            const steps = makeDeps({ settings: { autoSubmit: true, chosen: ['car'], only: true, ...caughtUp } });
            expect(await maybeEmergencyFillChallenge(challenge, 'tok', NOW, steps)).toBe('submitted');
        });
    });

    test('the deadline view and the runner agree on whether auto-fill owns the challenge', () => {
        const challenge = emergencyChallenge();
        const verdict = (spec: SettingsSpec) =>
            evaluateEmergencyFill(challenge, 'c1', makeSettings({ ...caughtUp, ...spec }), NOW).standDown;
        expect(verdict({ autoSubmit: true })).toBe(true);
        expect(verdict({ autoSubmit: true, chosen: ['car'], only: false })).toBe(true);
        expect(verdict({ autoSubmit: true, chosen: [], only: true })).toBe(true);
        expect(verdict({ autoSubmit: true, chosen: ['car'], only: true })).toBe(false);
        expect(verdict({ autoSubmit: true, chosen: 'not-a-list', only: true })).toBe(true);
        // Auto-fill off, or a must-include filter: already "may fill" without reading them.
        const read = (spec: SettingsSpec) => {
            const settings = makeSettings({ ...caughtUp, ...spec });
            evaluateEmergencyFill(challenge, 'c1', settings, NOW);
            return settings.getEffectiveSetting.mock.calls.map((call) => call[0]);
        };
        expect(read({ autoSubmit: false, chosen: ['car'], only: true })).not.toContain('chosenPhotos');
        expect(read({ autoSubmit: true, must: ['Pink'], chosen: ['car'], only: true })).not.toContain('chosenPhotos');
        expect(read({ autoSubmit: true, chosen: ['car'], only: true })).toContain('chosenPhotosOnly');
    });
});

describe('the list applies as it is saved', () => {
    test('settings that cannot be read leave no list', async () => {
        const deps = makeDeps();
        deps.settings = invalid(undefined);
        const result = await fillChallengeNow(makeChallenge(), 'tok', 'one', deps);
        expect(result.success).toBe(true);
    });
});

describe('forgetChosenPhotosMemory (a logout)', () => {
    test('the walk memo is dropped: the photo is looked up again', async () => {
        const deps = makeDeps({ library: [photo('theme-a')], settings: { chosen: ['car'], only: true } });
        const challenge = makeChallenge();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);

        forgetChosenPhotosMemory();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(2);
    });

    test('the explained skip is given again', async () => {
        const skipLog = makeLog();
        const deps = makeDeps({
            logger: skipLog.logger,
            library: [photo('theme-a')],
            settings: { chosen: ['car'], only: true },
        });
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        expect(skipLog.lines.warning.filter((m) => m.includes('skipped'))).toHaveLength(1);
        forgetChosenPhotosMemory();
        await maybeAutoFillChallenge(makeChallenge(), 'tok', NOW, deps);
        expect(skipLog.lines.warning.filter((m) => m.includes('skipped'))).toHaveLength(2);
    });
});

describe('swap ranking and the chosen photos settings', () => {
    const car = photo('car', ['Car']);
    const dog = photo('dog', ['Dog']);
    const rank = async (
        settings: SettingsSpec,
        opts: {
            excludeIds?: string[];
            enforceChosenOnly?: boolean;
            wantCount?: number;
            entries?: unknown[];
            themed?: PickerPhoto[];
        } = {},
        walkItems: PickerPhoto[] = [photo('theme-a'), photo('theme-b'), car, dog],
    ) => {
        forgetChosenPhotosMemory();
        const deps = makeDeps({
            library: opts.themed ?? [
                photo('theme-a', ['Pink'], { upload_date: 9300 }),
                photo('theme-b', ['Pink'], { upload_date: 9200 }),
            ],
            walkItems,
            settings,
        });
        const result = await rankCandidatesForChallenge(makeChallenge({ entries: opts.entries }), 'tok', deps, {
            usage: 'swap',
            wantCount: opts.wantCount ?? 1,
            excludeIds: new Set(opts.excludeIds ?? []),
            enforceChosenOnly: opts.enforceChosenOnly,
        });
        return { result, deps };
    };
    const ids = (result: Awaited<ReturnType<typeof rank>>['result']) =>
        result.status === 'ranked' ? result.picked.map((p) => p.id) : result.status;

    test('without a chosen list the ranking is the plain one and no library walk runs', async () => {
        const { result, deps } = await rank({}, { wantCount: 3 });
        expect(result).toEqual({ status: 'ranked', picked: [expect.anything(), expect.anything()] });
        expect(ids(result)).toEqual(['theme-a', 'theme-b']);
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });

    test('a chosen photo ranks first, and is found by the library walk when the themed search misses it', async () => {
        const { result, deps } = await rank({ chosen: ['car'] }, { wantCount: 2 });
        expect(ids(result)).toEqual(['car', 'theme-a']);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
    });

    test('with enforcement on and Submit Only on, only chosen photos are returned', async () => {
        const { result } = await rank({ chosen: ['car'], only: true }, { enforceChosenOnly: true, wantCount: 3 });
        expect(ids(result)).toEqual(['car']);
    });

    test('with enforcement on, Submit Only off still tops the pick up from the rest', async () => {
        const { result } = await rank({ chosen: ['car'], only: false }, { enforceChosenOnly: true, wantCount: 2 });
        expect(ids(result)).toEqual(['car', 'theme-a']);
    });

    test.each([
        ['excluded', { excludeIds: ['car'] }],
        ['entered', { entries: [{ id: 'existing' }, { id: 'car' }] }],
    ])('with every chosen photo %s, the pick is empty and nothing is fetched or walked', async (_name, opts) => {
        const { result, deps } = await rank({ chosen: ['car'], only: true }, { ...opts, enforceChosenOnly: true });
        expect(result).toEqual({ status: 'ranked', picked: [], noChosenLeft: true });
        expect(deps.getEligiblePhotos).not.toHaveBeenCalled();
        expect(deps.getEligiblePhotosWalk).not.toHaveBeenCalled();
    });

    test('with enforcement on and no chosen photo usable, the pick is empty', async () => {
        const { result } = await rank({ chosen: ['car'], only: true }, { enforceChosenOnly: true }, [
            photo('theme-a'),
            photo('car', ['Car'], { permission: { allowed: false, message: 'full' } }),
        ]);
        expect(result).toEqual({ status: 'ranked', picked: [], noChosenLeft: true });
    });

    test.each([
        ['excluded', { excludeIds: ['car'] }],
        ['entered', { entries: [{ id: 'existing' }, { id: 'car' }] }],
    ])('without enforcement, Submit Only does not hold back a photo when the chosen one is %s', async (_name, opts) => {
        const { result } = await rank({ chosen: ['car'], only: true }, { ...opts, wantCount: 2 });
        expect(ids(result)).toEqual(['theme-a', 'theme-b']);
    });

    test('in order, the chosen photos come in the list order', async () => {
        const forward = await rank({ chosen: ['dog', 'car'], inOrder: true }, { wantCount: 2 });
        expect(ids(forward.result)).toEqual(['dog', 'car']);
        const backward = await rank({ chosen: ['car', 'dog'], inOrder: true }, { wantCount: 2 });
        expect(ids(backward.result)).toEqual(['car', 'dog']);
    });

    test('in order with enforcement and Submit Only on, the first usable chosen photo in list order is picked and no other photo', async () => {
        const first = await rank(
            { chosen: ['dog', 'car'], inOrder: true, only: true },
            { enforceChosenOnly: true, wantCount: 1 },
        );
        expect(ids(first.result)).toEqual(['dog']);
        // The first photo of the list is refused: the next usable one in list order takes its place.
        const skipped = await rank({ chosen: ['dog', 'car'], inOrder: true, only: true }, { enforceChosenOnly: true }, [
            photo('theme-a'),
            photo('dog', ['Dog'], { permission: { allowed: false, message: 'full' } }),
            car,
        ]);
        expect(ids(skipped.result)).toEqual(['car']);
        // More slots than usable chosen photos: nothing from outside the list tops the pick up.
        const topUp = await rank(
            { chosen: ['dog', 'car'], inOrder: true, only: true },
            { enforceChosenOnly: true, wantCount: 4 },
        );
        expect(ids(topUp.result)).toEqual(['dog', 'car']);
    });

    test('the walk asks for the swap usage, and its memo leaves the submit memo empty', async () => {
        const { result, deps } = await rank({ chosen: ['car'] }, { wantCount: 2 });
        expect(ids(result)).toEqual(['car', 'theme-a']);
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledWith(
            'c1',
            'tok',
            expect.objectContaining({ usage: 'swap' }),
        );
        const lookup = async (usage?: 'swap') =>
            (
                await resolveMissingChosen({
                    challenge: makeChallenge(),
                    token: 'tok',
                    ids: ['car'],
                    eligible: [],
                    wantCount: 1,
                    allowWalk: false,
                    deps: { logger: makeLog().logger },
                    label: 'autoSubmit',
                    usage,
                })
            ).map((found) => found.id);
        // The swap memo remembers the photo; the submit memo knows nothing of it.
        expect(await lookup('swap')).toEqual(['car']);
        expect(await lookup()).toEqual([]);
    });

    test('an excluded chosen photo in the themed results does not stop the walk from finding the next one', async () => {
        // "dog" is the swapped-out chosen photo and is in the themed results; "car" is not.
        const { result, deps } = await rank(
            { chosen: ['dog', 'car'] },
            { excludeIds: ['dog'], themed: [photo('theme-a'), photo('dog', ['Pink'])] },
            [photo('theme-a'), car, photo('dog', ['Pink'])],
        );
        expect(deps.getEligiblePhotosWalk).toHaveBeenCalledTimes(1);
        expect(ids(result)).toEqual(['car']);
    });
});

describe('the lookup memo is kept per usage', () => {
    type WalkImpl = NonNullable<RankDeps['getEligiblePhotosWalk']>;
    type WalkFn = jest.MockedFunction<WalkImpl>;
    const car = photo('car', ['Car']);
    const refusedCar = photo('car', ['Car'], { permission: { allowed: false, message: 'full' } });
    const challenge = () => buildChallenge({ id: 'u1', member: { ranking: { entries: [] } } });
    const look = async (
        target: ReturnType<typeof challenge>,
        usage: 'submit' | 'swap' | undefined,
        walk: WalkFn,
        allowWalk = true,
    ) =>
        (
            await resolveMissingChosen({
                challenge: target,
                token: 'tok',
                ids: ['car'],
                eligible: [],
                wantCount: 1,
                allowWalk,
                deps: { getEligiblePhotosWalk: walk, logger: makeLog().logger },
                label: 'autoSubmit',
                usage,
            })
        ).map((found) => found.id);
    const walkOf = (...items: PickerPhoto[]): WalkFn =>
        jest.fn<ReturnType<WalkImpl>, Parameters<WalkImpl>>(async () => ({
            items,
            truncated: false,
            nextStart: items.length,
        }));

    test('the walk asks for the usage, submit by default', async () => {
        const walk = walkOf(car);
        await look(challenge(), 'swap', walk);
        await look(buildChallenge({ id: 'u2', member: { ranking: { entries: [] } } }), undefined, walk);
        expect(walk.mock.calls.map((call) => call[2])).toEqual([
            { logLabel: 'autoSubmit', usage: 'swap' },
            { logLabel: 'autoSubmit', usage: 'submit' },
        ]);
    });

    test('a swap verdict does not answer a later submit lookup', async () => {
        const target = challenge();
        expect(await look(target, 'swap', walkOf(car))).toEqual(['car']);
        // Nothing is remembered for submit: with no walk allowed it finds nothing, and with one it walks again.
        expect(await look(target, 'submit', walkOf(car), false)).toEqual([]);
        const submitWalk = walkOf(car);
        expect(await look(target, 'submit', submitWalk)).toEqual(['car']);
        expect(submitWalk).toHaveBeenCalledTimes(1);
        // The swap verdict is still its own.
        expect(await look(target, 'swap', walkOf(), false)).toEqual(['car']);
    });

    test('a submit walk that recorded the photo as refused does not answer a swap lookup, which walks again for swap', async () => {
        const target = challenge();
        expect(await look(target, 'submit', walkOf(refusedCar))).toEqual([]);
        const swapWalk = walkOf(car);
        expect(await look(target, 'swap', swapWalk)).toEqual(['car']);
        expect(swapWalk).toHaveBeenCalledTimes(1);
        expect(swapWalk.mock.calls[0]).toEqual(['u1', 'tok', { logLabel: 'autoSubmit', usage: 'swap' }]);
        // The submit memo still says refused: it is not walked again for that.
        const again = walkOf(car);
        expect(await look(target, 'submit', again)).toEqual([]);
        expect(again).not.toHaveBeenCalled();
    });

    test('a refused submit holds the photo back for the next submit fill and leaves the swap verdict alone', async () => {
        const target = challenge();
        await look(target, 'submit', walkOf(car));
        await look(target, 'swap', walkOf(car));
        refuseRememberedChosen(target, ['car'], Date.now());
        expect(await look(target, 'submit', walkOf(), false)).toEqual([]);
        expect(await look(target, 'swap', walkOf(), false)).toEqual(['car']);
    });
});
