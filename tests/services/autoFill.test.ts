/**
 * Tests for autoFill.ts — both the staggered scheduler entry point
 * (maybeAutoFillChallenge) and the manual GUI entry point (fillChallengeNow).
 */

import type * as autoFillModule from '../../src/ts/core/services/autoFill';
import type * as scheduleModule from '../../src/ts/core/services/autoFill/schedule';
import type * as valueStateModule from '../../src/ts/core/scenarios/valueState';
import type * as staggeredFillModule from '../../src/ts/core/services/autoFill/staggeredFill';
import type { ResolvedSubmitSchedule } from '../../src/ts/core/types/autoFill';
import type { ScenarioExpr } from '../../src/ts/core/types/scenario';
import type * as challengeFixturesModule from '../helpers/challengeFixtures';
import type * as lexiconModule from '../../src/ts/core/services/semantic/lexicon';
import type * as photoStatsModule from '../../src/ts/core/services/photoStats';
import type * as photoPickerModule from '../../src/ts/core/services/photoPicker';
import type * as entryAgeStoreModule from '../../src/ts/core/entryAgeStore';
import type { CategoryLogger } from '../../src/ts/core/logger';
import type { FillDeps, FillLogger, FillSettings } from '../../src/ts/core/types/autoFill';
import type { FillSchedule } from '../../src/ts/core/services/scheduleRemap';
import type { ActionResult, Challenge, ImageRecord } from '../../src/ts/core/types/gurushots';
import { isPlainObject } from '../../src/ts/core/plainObject';
import { invalid } from '../helpers/invalid';

jest.mock('../../src/ts/core/services/semantic/lexicon', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/services/semantic/lexicon')>(
        '../../src/ts/core/services/semantic/lexicon',
    ),
}));

// photoStats persists its cache through this store; keep it in memory so the
// suite never touches the real user-data directory.
let statsStoreData: unknown = null;
jest.mock('../../src/ts/core/settings/storage', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/settings/storage')>('../../src/ts/core/settings/storage'),
    createJsonStore: () => ({
        readRaw: () => statsStoreData,
        writeRaw: (data: unknown) => {
            statsStoreData = data;
        },
        getFilePath: () => '/tmp/photo-stats.json',
        initializeAsync: async () => {},
    }),
}));

const {
    maybeAutoFillChallenge,
    resolveAutoSubmitDue,
    maybeEmergencyFillChallenge,
    evaluateEmergencyFill,
    fillChallengeNow,
    submitPickedPhotos,
    submitNewEntryForAction,
    reflectNewEntry,
    getSlotsRemaining,
    fetchCandidatesForChallenge,
    describeSubmitFailure,
    resolveScheduleTarget,
    getNextScheduleThresholdSec,
    refreshChallengeState,
} = require('../../src/ts/core/services/autoFill') as typeof autoFillModule;
const { resolveAutoSubmitTrigger } =
    require('../../src/ts/core/services/autoFill/staggeredFill') as typeof staggeredFillModule;
const { buildChallenge } = require('../helpers/challengeFixtures') as typeof challengeFixturesModule;
const { createMemoryEntryAgeLedger } = require('../../src/ts/core/entryAgeStore') as typeof entryAgeStoreModule;

// Mirrors the schema default: "have ≥2 entries at T-30m, ≥3 at T-20m, ≥4 at
// T-10m" for a 4-slot challenge.
const DEFAULT_SCHEDULE = [
    { count: 2, seconds: 1800 },
    { count: 3, seconds: 1200 },
    { count: 4, seconds: 600 },
];

const makeChallenge = ({
    id = 'c1',
    closeIn = 600,
    maxSubmits = 4,
    entries = [],
    swaps,
    title = 'Pink In Nature',
    url = 'pink-in-nature23',
}: {
    id?: string;
    closeIn?: number;
    maxSubmits?: number;
    entries?: unknown[];
    swaps?: unknown[];
    title?: string;
    url?: string;
} = {}) =>
    buildChallenge({
        id,
        title,
        url,
        max_photo_submits: maxSubmits,
        close_time: 1_000_000 + closeIn,
        member: { ranking: { entries, swaps } },
    });

const NOW = 1_000_000;

beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
});

afterEach(() => jest.restoreAllMocks());

const allowedPhoto = (id: string, labels: string[] = ['Pink'], uploadDate = 9000) => ({
    id,
    labels,
    upload_date: uploadDate,
    permission: { allowed: true, message: null },
});

describe('uncertain auto-submit tracking', () => {
    test.each([
        { labels: ['Sea', 'Beach', 'Animal', 'Person'], promote: true },
        { labels: ['Sea', 'Parliament', 'Architecture'], promote: false },
    ])('selects seating ahead of off-theme labels with visual promotion $promote', async ({ labels, promote }) => {
        const challenge = {
            ...makeChallenge({ title: 'Have A Seat', entries: [{ id: 'existing' }] }),
            welcome_message:
                'Capture anything that is related to sitting. It could be a person or animal sitting or simply an object made for sitting.',
        };
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const logger = makeLogger();
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([allowedPhoto('off-theme', labels), allowedPhoto('seating', ['Chair'])]);
        const rankVisually = jest.fn<
            ReturnType<NonNullable<FillDeps['rankVisually']>>,
            Parameters<NonNullable<FillDeps['rankVisually']>>
        >(async (_challenge, ids, _eligible, wantCount) => (promote ? ['seating'] : ids.slice(0, wantCount)));
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            submitToChallenge,
            rankVisually,
        });
        expect(result).toBe('submitted');
        expect(rankVisually.mock.calls[0][1][0]).toBe('seating');
        expect(
            logger.withCategory.mock.results.flatMap(
                ({ value }) => (value as jest.MockedObject<CategoryLogger>).info.mock.calls,
            ),
        ).toContainEqual([
            expect.stringContaining('has a seating theme (its description asks for sitting or a seat)'),
            null,
        ]);
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['seating'], 'tok');
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', expect.objectContaining({ search: 'seat' }));
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', expect.objectContaining({ search: 'chair' }));
    });

    test.each(['Chair', [null]])('seating search falls back when labels are malformed: %p', async (labels) => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts.search === 'seat'
                ? [
                      invalid<import('../../src/ts/core/types/photoPicker').PickerPhoto>({
                          id: 'bad',
                          labels,
                          permission: { allowed: true },
                      }),
                  ]
                : opts.search
                  ? []
                  : [allowedPhoto('fallback', ['Couch'])],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({
                id: 'c1',
                title: 'Have A Seat',
                welcome_message: 'Capture anything that is related to sitting.',
            }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((photo) => photo.id)).toContain('fallback');
    });

    test('records an off-theme auto-fill, but not a matching or open-theme fill', async () => {
        for (const [title, labels, shouldIncludeTags, semantic, uncertain] of [
            ['Dogs', ['Car'], [], false, true],
            ['Dogs', ['Car'], ['Car'], false, true],
            ['Dogs', ['Car'], [], true, false],
            ['Dogs', ['Dog'], [], false, false],
            ['Open Theme', ['Car'], [], false, false],
        ] as const) {
            const ledger = createMemoryEntryAgeLedger();
            const challenge = makeChallenge({ title, entries: [{ id: 'existing' }] });
            const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
                settings: makeSettings({ autoSubmit: true, shouldIncludeTags: [...shouldIncludeTags] }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo', [...labels])]),
                getSemanticScores: jest.fn(async () =>
                    semantic ? new Map([['photo', { score: 0.9, support: 1 }]]) : null,
                ),
                submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
                rankVisually: jest.fn(async (_challenge, ids, _eligible, wantCount) => ids.slice(0, wantCount)),
                entryAges: ledger,
            });
            expect(result).toBe('submitted');
            expect(ledger.isUncertain(challenge.id, 'photo')).toBe(uncertain);
        }
    });

    test('a failed uncertainty write does not turn a successful submission into a failure', async () => {
        const challenge = makeChallenge({ title: 'Dogs', entries: [{ id: 'existing' }] });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo', ['Car'])]),
            submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
            rankVisually: jest.fn(async (_challenge, ids, _eligible, wantCount) => ids.slice(0, wantCount)),
            // The ledger itself never throws (its writes are logged and kept in memory); a ledger that did must still
            // not fail the submission.
            entryAges: {
                ...createMemoryEntryAgeLedger(),
                markUncertain: () => {
                    throw new Error('disk full');
                },
            },
        });
        expect(result).toBe('submitted');
    });

    test('a visual abstain falls back to the semantic and keyword evidence', async () => {
        // The model reports no evidence when it abstains ("Artificial vs Natural"
        // has no visible subject), so the photo is judged by its labels and score.
        for (const [labels, semantic, uncertain] of [
            [['Car'], true, false],
            [['Dog'], false, false],
            [['Car'], false, true],
        ] as const) {
            const ledger = createMemoryEntryAgeLedger();
            const challenge = makeChallenge({ title: 'Dogs', entries: [{ id: 'existing' }] });
            const logger = makeLogger();
            const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
                settings: makeSettings({ autoSubmit: true }),
                logger,
                getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo', [...labels])]),
                getSemanticScores: jest.fn(async () =>
                    semantic ? new Map([['photo', { score: 0.62, support: 1 }]]) : null,
                ),
                submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
                rankVisually: jest.fn(async (_challenge, ids, _eligible, wantCount) => ids.slice(0, wantCount)),
                entryAges: ledger,
            });
            expect(result).toBe('submitted');
            expect(ledger.isUncertain(challenge.id, 'photo')).toBe(uncertain);
            if (uncertain) {
                const warnings = logger.withCategory.mock.results.flatMap(
                    (result) => jest.mocked(result.value as jest.MockedObject<CategoryLogger>).warning.mock.calls,
                );
                expect(warnings).toEqual(expect.arrayContaining([[expect.stringContaining('no subject match'), null]]));
            }
        }
    });

    test('a visual check that accepts other photos but not this one marks it uncertain', async () => {
        const ledger = createMemoryEntryAgeLedger();
        const challenge = makeChallenge({ title: 'Dogs', entries: [{ id: 'existing' }] });
        const logger = makeLogger();
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo', ['Dog'])]),
            submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
            rankVisually: jest.fn(async (_challenge, ids, _eligible, wantCount, options) => {
                options.onVisualEvidence?.(new Set(['other']));
                return ids.slice(0, wantCount);
            }),
            entryAges: ledger,
        });
        expect(ledger.isUncertain(challenge.id, 'photo')).toBe(true);
        const warnings = logger.withCategory.mock.results.flatMap(
            (result) => jest.mocked(result.value as jest.MockedObject<CategoryLogger>).warning.mock.calls,
        );
        expect(warnings).toEqual(
            expect.arrayContaining([[expect.stringContaining('visual check did not confirm the subject'), null]]),
        );
    });

    test('description words alone do not confirm the challenge subject', async () => {
        const ledger = createMemoryEntryAgeLedger();
        const challenge = makeChallenge({ title: 'Dogs', entries: [{ id: 'existing' }] });
        challenge.welcome_message = 'Photograph your dog in a landscape you love.';
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo', ['Landscape'])]),
            submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
            rankVisually: jest.fn(async (_challenge, ids, _eligible, wantCount) => ids.slice(0, wantCount)),
            entryAges: ledger,
        });
        expect(result).toBe('submitted');
        expect(ledger.isUncertain(challenge.id, 'photo')).toBe(true);
    });

    test('visual confirmation can establish subject confidence without matching labels', async () => {
        const ledger = createMemoryEntryAgeLedger();
        const challenge = makeChallenge({ title: 'Dogs', entries: [{ id: 'existing' }] });
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo', ['Car'])]),
            submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
            rankVisually: jest.fn(async (_challenge, ids, _eligible, wantCount, options) => {
                options.onVisualEvidence?.(new Set(['photo']));
                return ids.slice(0, wantCount);
            }),
            entryAges: ledger,
        });
        expect(ledger.isUncertain(challenge.id, 'photo')).toBe(false);
    });

    test('does not infer uncertainty for a visual result absent from the scored pool', async () => {
        const ledger = createMemoryEntryAgeLedger();
        const challenge = makeChallenge({ title: 'Dogs', entries: [{ id: 'existing' }] });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo', ['Car'])]),
            submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
            rankVisually: jest.fn(async () => ['unexpected']),
            entryAges: ledger,
        });
        expect(result).toBe('submitted');
        expect(ledger.isUncertain(challenge.id, 'unexpected')).toBe(false);
    });
});

type GetEligiblePhotos = FillDeps['getEligiblePhotos'];
type SubmitToChallenge = FillDeps['submitToChallenge'];
type EligibleOptions = NonNullable<Parameters<GetEligiblePhotos>[2]>;

// withCategory returns only the methods the fill paths call.
type MockFillLogger = FillLogger & {
    withCategory: jest.Mock<jest.MockedObject<CategoryLogger>, [category: string]>;
};

const makeLogger = (): MockFillLogger => ({
    withCategory: jest.fn<jest.MockedObject<CategoryLogger>, [category: string]>(() =>
        invalid({
            info: jest.fn(),
            warning: jest.fn(),
            success: jest.fn(),
            error: jest.fn(),
            debug: jest.fn(),
        }),
    ),
    challengeTag: (c, t) =>
        c && typeof c === 'object'
            ? `[Challenge ${c.id ?? 'unknown'}: ${c.title ?? 'unknown'}]`
            : `[Challenge ${c ?? 'unknown'}: ${t ?? 'unknown'}]`,
});

const makeSettings = ({
    autoSubmit = false,
    schedule = DEFAULT_SCHEDULE,
    mustIncludeTags = [],
    shouldIncludeTags = [],
    submitWithoutTagMatch = true, // mirrors the schema default
    emergencySubmit = 300, // mirrors the schema default (5 minutes in seconds)
    ignoreTitleWords = [],
    manualPhotosOnly = false,
    autoSubmitTime = [],
    autoSubmitWindowMinutes = 60,
    timezone = 'UTC',
    chosenPhotos = [],
    chosenPhotosOnly = false,
}: {
    autoSubmit?: boolean;
    schedule?: FillSchedule;
    mustIncludeTags?: string[];
    shouldIncludeTags?: string[];
    submitWithoutTagMatch?: boolean;
    emergencySubmit?: number;
    ignoreTitleWords?: string[];
    manualPhotosOnly?: boolean;
    autoSubmitTime?: string[];
    autoSubmitWindowMinutes?: number;
    timezone?: string;
    chosenPhotos?: unknown[];
    chosenPhotosOnly?: boolean;
} = {}): jest.MockedObject<FillSettings> =>
    invalid({
        getEffectiveSetting: jest.fn((key: string) => {
            if (key === 'autoSubmit') return autoSubmit;
            if (key === 'autoSubmitSchedule') return schedule;
            if (key === 'mustIncludeTags') return mustIncludeTags;
            if (key === 'shouldIncludeTags') return shouldIncludeTags;
            if (key === 'submitWithoutTagMatch') return submitWithoutTagMatch;
            if (key === 'emergencySubmit') return emergencySubmit;
            if (key === 'manualPhotosOnly') return manualPhotosOnly;
            if (key === 'autoSubmitTime') return autoSubmitTime;
            if (key === 'autoSubmitWindowMinutes') return autoSubmitWindowMinutes;
            if (key === 'chosenPhotos') return chosenPhotos;
            if (key === 'chosenPhotosOnly') return chosenPhotosOnly;
            return null;
        }),
        // Title-aware tag resolver. The default stub carries no title rules, so it
        // resolves to the same tag values as getEffectiveSetting; the merge-by-title
        // behavior is covered in tests/settings/title-tag-rules.test.ts.
        getEffectiveTagSetting: jest.fn((key: string) => {
            if (key === 'mustIncludeTags') return mustIncludeTags;
            if (key === 'shouldIncludeTags') return shouldIncludeTags;
            return null;
        }),
        getEffectiveIgnoreTitleWords: jest.fn(() => (ignoreTitleWords.length > 0 ? ignoreTitleWords : null)),
        getSetting: jest.fn((key: string) => (key === 'timezone' ? timezone : null)),
    });

describe('ignore-words setting reaches the real fill path', () => {
    // Same class of gap as the tag-resolution one below: the value is resolved
    // in runFillAttempt and handed to three separate consumers, so assert it
    // through maybeAutoFillChallenge rather than trusting the plumbing by eye.
    test('a title word on the ignore list is not searched', async () => {
        const challenge = makeChallenge({ title: 'Epic Lighthouses', closeIn: 300, entries: [{ id: 'e1' }] });
        const searches: string[] = [];
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, ignoreTitleWords: ['epic'] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) => {
                if (opts && opts.search) {
                    searches.push(opts.search);
                    return [];
                }
                return [allowedPhoto('p1', ['Misc'])];
            }),
            submitToChallenge: jest.fn(async (): Promise<ActionResult> => ({ ok: true, raw: { success: true } })),
        });

        expect(searches).toContain('lighthouse');
        expect(searches).not.toContain('epic');
    });

    test('without the setting the qualifier is still searched', async () => {
        const challenge = makeChallenge({ title: 'Epic Lighthouses', closeIn: 300, entries: [{ id: 'e1' }] });
        const searches: string[] = [];
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) => {
                if (opts && opts.search) {
                    searches.push(opts.search);
                    return [];
                }
                return [allowedPhoto('p1', ['Misc'])];
            }),
            submitToChallenge: jest.fn(async (): Promise<ActionResult> => ({ ok: true, raw: { success: true } })),
        });

        // Head-noun first either way, so the subject leads the list.
        expect(searches[0]).toBe('lighthouse');
        expect(searches).toContain('epic');
    });
});

describe('tag-resolution deps reach the real fill path', () => {
    // runFillAttempt rebuilds a fresh deps object for
    // fetchCandidatesForChallenge instead of spreading `deps`, so a dep the
    // orchestrator supplies is silently dropped unless it is named there too.
    // Dropping these would leave tag resolution live for the join flow but dead
    // for ordinary auto-fill — the exact flow the feature exists for — and the
    // fallback warning would blame "no tag in your library" for a lookup that
    // was never attempted. Drive the real entry point, not
    // fetchCandidatesForChallenge directly, or the gap is invisible.
    test('maybeAutoFillChallenge forwards searchTagAutocomplete and getCurrentMemberProfile', async () => {
        const challenge = makeChallenge({ closeIn: 300, entries: [{ id: 'e1' }] });
        const searchTagAutocomplete = jest.fn(async () => []);
        const getCurrentMemberProfile = jest.fn(async () => ({ id: 'member-hash', userName: 'guru' }));

        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            // Themed searches miss; the unfiltered library still has a photo, so
            // the fill proceeds and the resolution attempt is reached.
            getEligiblePhotos: jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
                opts && opts.search ? [] : [allowedPhoto('p1', ['Misc'])],
            ),
            submitToChallenge: jest.fn(async (): Promise<ActionResult> => ({ ok: true, raw: { success: true } })),
            searchTagAutocomplete,
            getCurrentMemberProfile,
        });

        expect(getCurrentMemberProfile).toHaveBeenCalled();
        expect(searchTagAutocomplete).toHaveBeenCalled();
    });
});

describe('maybeAutoFillChallenge — staggered auto-fill', () => {
    test('clock-only schedule submits one photo with a fresh live re-check', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 3, entries: [{ id: 'e1' }], closeIn: 3600 });
        const logger = makeLogger();
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }),
            submitToChallenge,
        });

        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
        const success = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([message]) => message),
        );
        expect(success).toEqual([expect.stringContaining(`clock ${clockTime} (UTC) authorized`)]);
    });

    test('a clock-only attempt that expires during verification cancels its POST', async () => {
        const startMs = NOW * 1000;
        const clock = jest.spyOn(Date, 'now').mockReturnValue(startMs);
        const clockTime = new Date(startMs).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 3600 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                schedule: [],
                autoSubmitTime: [clockTime],
                autoSubmitWindowMinutes: 5,
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }),
            rankVisually: jest.fn(async (_challenge, ids) => {
                clock.mockReturnValue(startMs + 5 * 60_000);
                return ids;
            }),
            submitToChallenge,
        });

        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('a clock window that ends during verification still submits when a relative target is due by then, authorized by the relative schedule', async () => {
        const startMs = NOW * 1000;
        const clock = jest.spyOn(Date, 'now').mockReturnValue(startMs);
        const clockTime = new Date(startMs).toISOString().slice(11, 16);
        // 2 entries at 20.5 min left: the relative target is 2 (met), only the clock window asks for more.
        const challenge = makeChallenge({
            maxSubmits: 4,
            entries: [{ id: 'e1' }, { id: 'e2' }],
            closeIn: 20 * 60 + 30,
        });
        const logger = makeLogger();
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                autoSubmitTime: [clockTime],
                autoSubmitWindowMinutes: 5,
            }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }),
            // Verification outlasts the window; by then 15.5 min remain, so the 3-at-20-min row is due.
            rankVisually: jest.fn(async (_challenge, ids) => {
                clock.mockReturnValue(startMs + 5 * 60_000);
                return ids;
            }),
            wallClockNow: () => Math.floor(Date.now() / 1000),
            submitToChallenge,
        });

        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
        const success = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([message]) => message),
        );
        expect(success).toEqual([expect.stringContaining('the relative schedule authorized this submission')]);
    });

    test('a clock window still open after verification cannot submit after the challenge closes', async () => {
        const startMs = NOW * 1000;
        const clock = jest.spyOn(Date, 'now').mockReturnValue(startMs);
        const clockTime = new Date(startMs).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                schedule: [],
                autoSubmitTime: [clockTime],
                autoSubmitWindowMinutes: 60,
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }),
            rankVisually: jest.fn(async (_challenge, ids) => {
                clock.mockReturnValue((NOW + 61) * 1000);
                return ids;
            }),
            wallClockNow: () => Math.floor(Date.now() / 1000),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test.each([
        ['Auto-Submit is turned off', 'autoSubmit'],
        ['Manual Only is turned on', 'manualPhotosOnly'],
        ['the relative schedule is cleared', 'autoSubmitSchedule'],
    ] as const)('rechecks relative-only authorization when %s during verification', async (_label, changedKey) => {
        let changed = false;
        const settings = makeSettings({ autoSubmit: true, schedule: [{ count: 2, seconds: 600 }] });
        const resolveSetting = settings.getEffectiveSetting.getMockImplementation()!;
        settings.getEffectiveSetting.mockImplementation((key, challengeId) => {
            if (changed && key === changedKey) {
                if (changedKey === 'autoSubmit') return false;
                if (changedKey === 'manualPhotosOnly') return true;
                return [];
            }
            return resolveSetting(key, challengeId);
        });
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings,
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            rankVisually: jest.fn(async (_challenge, ids) => {
                changed = true;
                return ids;
            }),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('a final live capacity update can close every relative-only slot before POST', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [{ count: 3, seconds: 600 }] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 2,
                        close_time: NOW + 9 * 60,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: { entries: [{ id: 'e1' }, { id: 'manual1' }], exposure: { exposure_factor: 100 } },
                        },
                    },
                ],
            }),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test.each([0, 1.5])(
        'an invalid final live capacity of %p does not authorize a clock-only submission from stale state',
        async (liveCapacity) => {
            jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
            const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
            const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 3600 });
            const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
            const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
                settings: makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
                getActiveChallenges: jest.fn().mockResolvedValue({
                    challenges: [
                        {
                            id: 'c1',
                            max_photo_submits: liveCapacity,
                            close_time: NOW + 3600,
                            member: {
                                boost: { state: 'LOCKED', timeout: 0 },
                                ranking: { entries: [{ id: 'e1' }], exposure: { exposure_factor: 100 } },
                            },
                        },
                    ],
                }),
                submitToChallenge,
            });
            expect(result).toBe('skipped');
            expect(submitToChallenge).not.toHaveBeenCalled();
        },
    );

    test('an invalid final live close time does not authorize a clock-only submission from stale state', async () => {
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 3600 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 4,
                        close_time: Number.NaN,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: { entries: [{ id: 'e1' }], exposure: { exposure_factor: 100 } },
                        },
                    },
                ],
            }),
            submitToChallenge,
        });

        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('a final live close-time update cancels a clock-only submission', async () => {
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 3600 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 4,
                        close_time: NOW,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: { entries: [{ id: 'e1' }], exposure: { exposure_factor: 100 } },
                        },
                    },
                ],
            }),
            submitToChallenge,
        });

        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test.each([
        ['the selected photo is already entered', [{ id: 'e1' }, { id: 'p1' }], 'skipped'],
        ['a different manual photo is entered', [{ id: 'e1' }, { id: 'manual1' }], 'submitted'],
    ] as const)('uses final live entry ids when %s', async (_label, entries, expected) => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [{ count: 3, seconds: 600 }] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 4,
                        close_time: NOW + 9 * 60,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: { entries, exposure: { exposure_factor: 100 } },
                        },
                    },
                ],
            }),
            submitToChallenge,
        });
        expect(result).toBe(expected);
        if (expected === 'skipped') expect(submitToChallenge).not.toHaveBeenCalled();
        else expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
    });

    test.each([
        ['Auto-Submit is turned off', 'autoSubmit'],
        ['Manual Only is turned on', 'manualPhotosOnly'],
    ] as const)('rechecks final live settings when %s during verification', async (_label, changedKey) => {
        const startMs = NOW * 1000;
        jest.spyOn(Date, 'now').mockReturnValue(startMs);
        const clockTime = new Date(startMs).toISOString().slice(11, 16);
        let changed = false;
        const settings = makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] });
        const resolveSetting = settings.getEffectiveSetting.getMockImplementation()!;
        settings.getEffectiveSetting.mockImplementation((key, challengeId) => {
            if (changed && key === changedKey) return changedKey === 'autoSubmit' ? false : true;
            return resolveSetting(key, challengeId);
        });
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 3600 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings,
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }),
            rankVisually: jest.fn(async (_challenge, ids) => {
                changed = true;
                return ids;
            }),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('a manual entry that consumes the final slot during verification cancels a clock submission', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 3600 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 4,
                        close_time: NOW + 900,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: { entries: [{ id: 'e1' }, { id: 'manual1' }], exposure: { exposure_factor: 100 } },
                        },
                    },
                ],
            }),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('logs the final relative authorizer after a larger clock target expires and live entries change', async () => {
        const startMs = NOW * 1000;
        const clock = jest.spyOn(Date, 'now').mockReturnValue(startMs);
        const clockTime = new Date(startMs).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 900 });
        const logger = makeLogger();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                schedule: [{ count: 3, seconds: 600 }],
                autoSubmitTime: [clockTime],
                autoSubmitWindowMinutes: 5,
            }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 4,
                        close_time: NOW + 900,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: { entries: [{ id: 'e1' }, { id: 'manual1' }], exposure: { exposure_factor: 100 } },
                        },
                    },
                ],
            }),
            rankVisually: jest.fn(async (_challenge, ids) => {
                clock.mockReturnValue(startMs + 5 * 60_000);
                return ids;
            }),
            wallClockNow: () => Math.floor(Date.now() / 1000),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(result).toBe('submitted');
        const success = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([message]) => message),
        );
        expect(success).toEqual([expect.stringContaining('the relative schedule authorized this submission')]);
        expect(success).toEqual([expect.stringContaining('1 slots remain')]);
        expect(success).toEqual([expect.not.stringContaining(`clock ${clockTime}`)]);
    });

    test('a failed refresh can still submit for an independently due relative target', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 300 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                schedule: [{ count: 2, seconds: 600 }],
                autoSubmitTime: [clockTime],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockRejectedValue(new Error('offline')),
            submitToChallenge,
        });

        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
    });

    test('a clock-only attempt stands down when the live refresh fails', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 3600 });
        const logger = makeLogger();
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockRejectedValue(new Error('offline')),
            submitToChallenge,
        });

        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
        const info = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).info.mock.calls.map(([message]) => message),
        );
        expect(info).toContainEqual(expect.stringContaining('clock window needs a fresh challenge state'));
    });

    test.each(['gone', 'invalid'] as const)(
        'a clock-only attempt stands down when the post-verification refresh is %s',
        async (state) => {
            jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
            const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
            const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 3600 });
            const getActiveChallenges = jest
                .fn()
                .mockResolvedValueOnce({ challenges: [challenge] })
                .mockResolvedValueOnce(
                    state === 'gone'
                        ? { challenges: [makeChallenge({ id: 'other' })] }
                        : { challenges: [], pruneUnsafe: true },
                );
            const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

            const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
                settings: makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: [clockTime] }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
                getActiveChallenges,
                submitToChallenge,
            });

            expect(result).toBe('skipped');
            expect(getActiveChallenges).toHaveBeenCalledTimes(2);
            expect(submitToChallenge).not.toHaveBeenCalled();
        },
    );

    test('a smaller challenge records both clock and remapped relative authorization', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 300 });
        const logger = makeLogger();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                schedule: [{ count: 4, seconds: 600 }],
                autoSubmitTime: [clockTime],
            }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });

        expect(result).toBe('submitted');
        const success = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([message]) => message),
        );
        expect(success).toEqual([
            expect.stringContaining('2-image challenge — the target of 2 entries follows the Image 4 time'),
        ]);
        expect(success).toEqual([
            expect.stringContaining(`clock ${clockTime} (UTC) and the relative schedule authorized`),
        ]);
    });

    test('both authorization attributes the remap note to the due relative row, not a future row', async () => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
        const clockTime = new Date(NOW * 1000).toISOString().slice(11, 16);
        const challenge = makeChallenge({ maxSubmits: 3, entries: [{ id: 'e1' }], closeIn: 500 });
        const logger = makeLogger();

        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                // End-alignment maps Image 3 to target 2. Image 4 stays in
                // the future, while the active clock window still targets 3.
                schedule: [
                    { count: 3, seconds: 600 },
                    { count: 4, seconds: 300 },
                ],
                autoSubmitTime: [clockTime],
            }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });

        expect(result).toBe('submitted');
        const success = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([message]) => message),
        );
        expect(success).toEqual([
            expect.stringContaining('3-image challenge — the target of 2 entries follows the Image 3 time'),
        ]);
        expect(success).toEqual([expect.not.stringContaining('Image 4 time')]);
        expect(success).toEqual([
            expect.stringContaining(`clock ${clockTime} (UTC) and the relative schedule authorized`),
        ]);
    });

    test('returns disabled when autoSubmit setting is false', async () => {
        const challenge = makeChallenge({ entries: [{ id: 'e1' }] });
        const getEligiblePhotos = jest.fn();
        const submitToChallenge = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('disabled');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('returns disabled while Manual Only is on, even with auto-submit on', async () => {
        const challenge = makeChallenge({ entries: [{ id: 'e1' }] });
        const getEligiblePhotos = jest.fn();
        const submitToChallenge = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, manualPhotosOnly: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('disabled');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('returns skipped when challenge already closed', async () => {
        const challenge = makeChallenge({ closeIn: -10 });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });

    test('returns skipped when no slots remaining', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }, { id: 'e2' }] });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });

    test('schedule: 2 entries at T-25m → target 2 already met → skipped (too early)', async () => {
        // Only the {count:2, seconds:1800} row applies at T-25m; entries=2 satisfies it.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 25 * 60 });
        const getEligiblePhotos = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
    });

    test('schedule: 2 entries at T-19m → target 3 → submits', async () => {
        // At T-19m the {count:3, seconds:1200} row applies; entries=2 < 3.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 19 * 60 });
        const getEligiblePhotos = jest
            .fn<ReturnType<GetEligiblePhotos>, Parameters<GetEligiblePhotos>>()
            .mockResolvedValue([allowedPhoto('p1', ['Pink'])]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const logger = makeLogger();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        // Theme-narrowed fetch: the title "Pink In Nature" derives search
        // terms, so the eligible-photo fetch is issued with a `search` filter
        // rather than the bare 2-arg call.
        //
        // The themed budget must stay STRICTLY under api/submissions.ts's own
        // PAGINATE_BUDGET_MS (20000): up to SEARCH_TERMS_CAP of these walks run
        // concurrently seconds before a close, and the themed phase may run
        // twice (raw terms, then the tag-resolver retry). `expect.any(Number)`
        // alone would not notice the two being accidentally equalised.
        const themedBudget = getEligiblePhotos.mock.calls.find(([, , o]) => o && o.search)![2]!.budgetMs;
        expect(themedBudget).toBeGreaterThan(0);
        expect(themedBudget).toBeLessThanOrEqual(8000);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', {
            search: 'pink',
            paginate: true,
            budgetMs: expect.any(Number),
            logLabel: 'autoSubmit',
        });
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
        expect(
            logger.withCategory.mock.results.flatMap(
                ({ value }) => (value as jest.MockedObject<CategoryLogger>).info.mock.calls,
            ),
        ).toContainEqual([
            expect.stringContaining('submitted photo p1 selection details'),
            expect.objectContaining({
                candidateCount: 1,
                labels: ['Pink'],
                theme: expect.objectContaining({ keywordScore: expect.any(Number) }),
                popularityTie: false,
            }),
        ]);
    });

    test('the visual re-rank can replace the tag pick before submission', async () => {
        const challenge = makeChallenge({ entries: [{ id: 'e1' }], closeIn: 19 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const rankVisually = jest.fn().mockResolvedValue(['p2']);
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2')]),
            submitToChallenge,
            rankVisually,
        });
        expect(result).toBe('submitted');
        expect(rankVisually).toHaveBeenCalledWith(
            challenge,
            expect.arrayContaining(['p1', 'p2']),
            expect.any(Array),
            1,
            expect.objectContaining({ logger: expect.any(Object), ignoreWords: null }),
        );
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p2'], 'tok');
    });

    test('selection log records absent labels and a verifier pick outside the scored pool', async () => {
        const challenge = makeChallenge({ entries: [{ id: 'e1' }], closeIn: 19 * 60 });
        const logger = makeLogger();
        const deps = {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([{ ...allowedPhoto('p1'), labels: undefined }]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        };
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        const details = () =>
            logger.withCategory.mock.results
                .flatMap(({ value }) => (value as jest.MockedObject<CategoryLogger>).info.mock.calls)
                .filter(([message]) => message.includes('selection details'));
        expect(details()).toContainEqual([
            expect.stringContaining('submitted photo p1'),
            expect.objectContaining({ labels: [] }),
        ]);

        logger.withCategory.mockClear();
        expect(
            await maybeAutoFillChallenge(makeChallenge({ entries: [{ id: 'e1' }], closeIn: 19 * 60 }), 'tok', NOW, {
                ...deps,
                rankVisually: jest.fn().mockResolvedValue(['not-\nscored']),
            }),
        ).toBe('submitted');
        expect(details()).toContainEqual([
            expect.stringContaining('submitted photo not- scored'),
            { candidateCount: 1, scoredCandidateFound: false },
        ]);
    });

    test.each([
        ['rejects with an Error', () => Promise.reject(new Error('model crashed')), 'model crashed'],
        ['rejects with a bare value', () => Promise.reject('bare failure'), 'bare failure'],
        ['rejects with null', () => Promise.reject(null), 'null'],
        ['returns a non-array', () => Promise.resolve(null), null],
        ['returns the wrong number of ids', () => Promise.resolve([]), null],
    ])('a verifier that %s keeps the tag pick', async (_name, verifier, warning) => {
        const challenge = makeChallenge({ entries: [{ id: 'e1' }], closeIn: 19 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const logger = makeLogger();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2')]),
            submitToChallenge,
            rankVisually: invalid(jest.fn<Promise<unknown>, []>(verifier)),
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
        const warned = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).warning.mock.calls.map(([message]) => message),
        );
        const failures = warned.filter((message) => message.startsWith('Visual check failed for'));
        expect(failures).toEqual(warning ? [expect.stringContaining(warning)] : []);
    });

    test('schedule: single {2 @ T-10m} row, T-11m → not yet due → skipped', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 11 * 60 });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [{ count: 2, seconds: 600 }] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });

    test('schedule: single {2 @ T-10m} row, T-9m → due → submits', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const getEligiblePhotos = jest.fn().mockResolvedValue([allowedPhoto('p1')]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [{ count: 2, seconds: 600 }] }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
    });

    test('only one photo is submitted per call (the staggering trick)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2'), allowedPhoto('p3'), allowedPhoto('p4')]);
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        const submittedIds = submitToChallenge.mock.calls[0][1];
        expect(submittedIds).toHaveLength(1);
    });

    test('returns no-eligible-photos when picker returns empty', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 5 * 60 });
        const getEligiblePhotos = jest.fn().mockResolvedValue([]);
        const submitToChallenge = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('no-eligible-photos');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('a photo swapped out of the challenge is not picked again; the next one is', async () => {
        // Newest upload wins a tie, so the swapped-out photo ranks best without the swap history.
        const challenge = makeChallenge({ entries: [{ id: 'e1' }], swaps: [{ id: 'swapped' }] });
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('swapped', ['Pink'], 9500), allowedPhoto('fresh', ['Pink'], 9000)]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge.mock.calls[0][1]).toEqual(['fresh']);
    });

    test('the only eligible photo being swapped out leaves the fill with no pick', async () => {
        const challenge = makeChallenge({ entries: [{ id: 'e1' }], swaps: [{ id: 'only' }] });
        const submitToChallenge = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('only')]),
            submitToChallenge,
        });
        expect(result).toBe('no-eligible-photos');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('every themed hit swapped out falls back to the unfiltered walk and submits an off-theme photo', async () => {
        const challenge = makeChallenge({ entries: [{ id: 'e1' }], swaps: [{ id: 'swapped' }] });
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const logger = makeLogger();
        // Themed calls (they carry a `search` term) surface only the swapped-out
        // photo; the unfiltered walk (no `search`) returns the rest of the library.
        const getEligiblePhotos = jest.fn<ReturnType<GetEligiblePhotos>, Parameters<GetEligiblePhotos>>(
            async (_id, _tok, opts: EligibleOptions = {}) =>
                opts.search ? [allowedPhoto('swapped', ['Pink'], 9500)] : [allowedPhoto('off', ['Car'], 9000)],
        );
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge.mock.calls[0][1]).toEqual(['off']);
        const walkCalls = getEligiblePhotos.mock.calls.filter(([, , opts]) => !opts?.search);
        expect(walkCalls.length).toBeGreaterThan(0);
        const warnings = logger.withCategory.mock.results.flatMap(({ value }) =>
            jest.mocked(value as jest.MockedObject<CategoryLogger>).warning.mock.calls.map(([m]) => m),
        );
        expect(warnings.some((m) => m.includes('tag search found nothing'))).toBe(true);
    });

    test('a themed hit that is not swapped out still returns early — no unfiltered walk', async () => {
        const challenge = makeChallenge({ title: 'Pink', entries: [{ id: 'e1' }], swaps: [{ id: 'swapped' }] });
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const getEligiblePhotos = jest.fn<ReturnType<GetEligiblePhotos>, Parameters<GetEligiblePhotos>>(
            async (_id, _tok, opts: EligibleOptions = {}) =>
                opts.search ? [allowedPhoto('fresh', ['Pink'], 9500)] : [allowedPhoto('off', ['Car'], 9000)],
        );
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge.mock.calls[0][1]).toEqual(['fresh']);
        expect(getEligiblePhotos.mock.calls.filter(([, , opts]) => !opts?.search)).toEqual([]);
    });

    test('returns error when getEligiblePhotos throws', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const getEligiblePhotos = jest.fn().mockRejectedValue(new Error('network'));
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('error');
    });

    test('returns error when submit returns ok=false', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: false, raw: null }),
        });
        expect(result).toBe('error');
    });

    test('returns error when submit throws (no crash)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockRejectedValue(new Error('boom')),
        });
        expect(result).toBe('error');
    });

    test('returns skipped when challenge has no id', async () => {
        const result = await maybeAutoFillChallenge(invalid({ title: 'orphan' }), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });

    test('treats non-array entries as 0 (defensive against malformed API)', async () => {
        const challenge = invalid<Challenge>({
            id: 'c1',
            max_photo_submits: 4,
            close_time: NOW + 5 * 60,
            member: { ranking: { entries: 'oops' } },
        });
        const getEligiblePhotos = jest.fn().mockResolvedValue([allowedPhoto('p1')]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        // slotsRemaining = max(0, 4 - 0) = 4; at T-5m every row applies → target 4 > 0 → submits
        expect(result).toBe('submitted');
    });

    test('treats missing max_photo_submits as 0 (skipped — no slots)', async () => {
        const challenge = invalid<Challenge>({
            id: 'c1',
            close_time: NOW + 5 * 60,
            member: { ranking: { entries: [] } },
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });

    test('returns skipped when close_time is not a finite number', async () => {
        const challenge = invalid<Challenge>({
            id: 'c1',
            close_time: 'not-a-number',
            max_photo_submits: 4,
            member: { ranking: { entries: [] } },
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });

    test('returns no-schedule when the schedule setting is not an array (null)', async () => {
        // Toggle on but no usable schedule: a deliberate opt-out state,
        // distinct from 'disabled' (toggle off).
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 15 * 60 });
        const getEligiblePhotos = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: invalid(null) }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('no-schedule');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
    });

    test('returns no-schedule for an empty-array schedule', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: [] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('no-schedule');
    });

    test('returns no-schedule for a non-array (string) schedule', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, schedule: invalid('garbage') }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('no-schedule');
    });

    test('malformed non-empty schedule rows → skipped (desired 0), never throws', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn();
        await expect(
            maybeAutoFillChallenge(challenge, 'tok', NOW, {
                settings: makeSettings({ autoSubmit: true, schedule: invalid([{ count: 'x' }]) }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn(),
                submitToChallenge,
            }),
        ).resolves.toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('shifted fill logs the row that set the TARGET, even when the entry sits on an off row', async () => {
        // Schedule {2 @ 30m, 3 off, 4 @ 10m} on a 3-image challenge: shift 1,
        // effective rows {2 off, 3 @ 600s}. At T-~8m the target 3 comes from
        // the original Image-4 row; entry 2 fills only as catch-up (its own
        // remapped row is off). The log must attribute Image 4 — naming
        // "Image 3" (the arithmetic entry+shift) would point at a disabled row.
        const success = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning: jest.fn(), success, error: jest.fn(), debug: jest.fn() }),
            challengeTag: (c: Challenge) => `[Challenge ${c.id}]`,
        });
        const challenge = makeChallenge({ maxSubmits: 3, entries: [{ id: 'e1' }], closeIn: 500 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                schedule: [
                    { count: 2, seconds: 1800 },
                    { count: 3, seconds: 0 },
                    { count: 4, seconds: 600 },
                ],
            }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(success).toHaveBeenCalledWith(
            expect.stringContaining('3-image challenge — the target of 3 entries follows the Image 4 time'),
            null,
        );
        expect(success).toHaveBeenCalledWith(
            expect.stringContaining('the relative schedule authorized this submission'),
            null,
        );
    });

    test('unshifted fill logs no schedule-shift note', async () => {
        const success = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning: jest.fn(), success, error: jest.fn(), debug: jest.fn() }),
            challengeTag: (c: Challenge) => `[Challenge ${c.id}]`,
        });
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(success).toHaveBeenCalledWith(expect.not.stringContaining('-image challenge'), null);
    });

    test('catch-up: entries far below the current target still submit one per call', async () => {
        // T-5m → target 4, but only 1 entry exists (the app was behind
        // schedule). One photo goes in now; the next cycle catches up further.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 5 * 60 });
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2')]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(1);
    });

    test('logs a coverage-gap warning when the schedule tops out below max_photo_submits', async () => {
        // Schedule tops out at 4 but the challenge allows 6: with 4 entries and
        // the schedule satisfied, the remaining 2 slots are left to emergency
        // fill — a WARNING must say so (only `debug`/`api` are compiled out of
        // packaged builds; the level here is about severity, not reach).
        const warning = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning, success: jest.fn(), error: jest.fn(), debug: jest.fn() }),
            challengeTag: (c: Challenge) => `[Challenge ${c.id}]`,
        });
        const challenge = makeChallenge({
            maxSubmits: 6,
            entries: [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }, { id: 'e4' }],
            closeIn: 5 * 60, // inside every row's window → desired = 4 (the schedule's top)
        });
        const submitToChallenge = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn(),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('schedule tops out at 4 entries'), null);
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('allows 6'), null);
    });

    test('does not warn that emergency fill owns remaining slots when a future clock window can submit them', async () => {
        const warning = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning, success: jest.fn(), error: jest.fn(), debug: jest.fn() }),
            challengeTag: (c: Challenge) => `[Challenge ${c.id}]`,
        });
        const challenge = makeChallenge({
            maxSubmits: 6,
            entries: [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }, { id: 'e4' }],
            closeIn: 5 * 60,
        });
        const nextClockTime = new Date((NOW + 60) * 1000).toISOString().slice(11, 16);

        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, autoSubmitTime: [nextClockTime] }),
            logger,
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });

        expect(result).toBe('skipped');
        expect(warning).not.toHaveBeenCalled();
    });

    test('2-image challenge: no fill at the Image-2 time and no coverage-gap warning', async () => {
        // End-to-end: at T-15m a 2-image challenge with one entry must not
        // fill its 2nd (final) photo via the Image-2 row @ 30m. End-aligned,
        // the 2nd photo follows the Image-4 row @ 10m, so this
        // cycle must skip — and the coverage-gap warning must stay silent (the
        // end-aligned top target equals the challenge limit; there is no gap).
        const warning = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning, success: jest.fn(), error: jest.fn(), debug: jest.fn() }),
            challengeTag: (c: Challenge) => `[Challenge ${c.id}]`,
        });
        const challenge = makeChallenge({
            maxSubmits: 2,
            entries: [{ id: 'e1' }],
            closeIn: 15 * 60,
        });
        const submitToChallenge = jest.fn();
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn(),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
        expect(warning).not.toHaveBeenCalled();
    });

    test('mustIncludeTags hard-filters: with submitWithoutTagMatch off, no-match photo is not submitted', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['sunset'],
                submitWithoutTagMatch: false,
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('no-eligible-photos');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('submitWithoutTagMatch default ON: no-match photo IS submitted (fallback)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            // submitWithoutTagMatch defaults to true in makeSettings
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['sunset'],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
    });

    test('submitWithoutTagMatch does NOT override an actual match (matching photo still wins)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['sunset'],
                submitWithoutTagMatch: true,
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('match', ['Sunset']), allowedPhoto('other', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['match'], 'tok');
    });

    test('mustIncludeTags lets matching photo through', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['sunset'],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('keep', ['Sunset']), allowedPhoto('drop', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['keep'], 'tok');
    });

    test('multi-tag ALL: photo missing one required tag is not submitted (submitWithoutTagMatch off)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['sunset', 'beach'],
                submitWithoutTagMatch: false,
            }),
            logger: makeLogger(),
            // Only carries one of the two required tags → excluded under ALL.
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Sunset'])]),
            submitToChallenge,
        });
        expect(result).toBe('no-eligible-photos');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('multi-tag ALL: full match wins over partial match', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['sunset', 'beach'],
                submitWithoutTagMatch: true,
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('full', ['Sunset', 'Beach']), allowedPhoto('partial', ['Sunset'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        // 'partial' is excluded; 'full' matches every tag so the fallback never fires.
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['full'], 'tok');
    });

    test('multi-tag ALL: no photo matches all tags → fallback fires (default on)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            // submitWithoutTagMatch defaults to true in makeSettings
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['sunset', 'beach'],
            }),
            logger: makeLogger(),
            // Each photo carries only one of the two required tags, so the ALL
            // filter empties out and the default-on fallback submits anyway.
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('p1', ['Sunset']), allowedPhoto('p2', ['Beach'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalled();
    });

    test('getEffectiveSetting returning null for tag settings means "no filter"', async () => {
        // Real settings.ts can return null when no global default is set;
        // tokeniseTagList handles null/undefined → []. Verify the picker
        // is reached with both photos eligible.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const settings = invalid<FillSettings>({
            getEffectiveSetting: jest.fn((key: string) => {
                if (key === 'autoSubmit') return true;
                if (key === 'autoSubmitSchedule') return DEFAULT_SCHEDULE;
                return null;
            }),
            // No title rule + null base → stays null ("no filter").
            getEffectiveTagSetting: jest.fn(() => null),
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings,
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
    });

    test('tag lists resolve via getEffectiveTagSetting with the full challenge (enables title rules)', async () => {
        // Title-based rules need the challenge title, so the engine must resolve
        // tags through getEffectiveTagSetting(key, challenge), not the id-only
        // getEffectiveSetting(key, id). Guard the wiring against regressions.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const settings = makeSettings({ autoSubmit: true, mustIncludeTags: ['hat'] });
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings,
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Hat'])]),
            submitToChallenge,
        });
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith('mustIncludeTags', challenge);
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith('shouldIncludeTags', challenge);
    });

    test('shouldIncludeTags re-orders pick within the eligible set', async () => {
        // Without should: 'themed' wins via keyword score (label "Pink" matches challenge "pink").
        // With should=['sunset']: 'preferred' wins despite zero keyword score.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                shouldIncludeTags: ['sunset'],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('themed', ['Pink']), allowedPhoto('preferred', ['Sunset'])]),
            submitToChallenge,
        });
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['preferred'], 'tok');
    });

    test.each([
        ['a bare value', 'string-not-error'],
        ['null', null],
    ])('error path handles a thrown non-Error (%s) gracefully', async (_name, thrown) => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 5 * 60 });
        const fetchResult = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockRejectedValue(thrown),
            submitToChallenge: jest.fn(),
        });
        expect(fetchResult).toBe('error');

        const submitResult = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockRejectedValue(thrown),
        });
        expect(submitResult).toBe('error');
    });
});

describe('resolveAutoSubmitDue — is an Auto-Submit due now', () => {
    const dueChallenge = () =>
        makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 15 * 60 });
    const deps = (settings = makeSettings({ autoSubmit: true })) => ({
        settings,
        logger: makeLogger(),
        getEligiblePhotos: jest.fn(),
        submitToChallenge: jest.fn(),
    });

    test('due: carries the trigger, the resolved schedule, the target and the free slots, and touches nothing', () => {
        const challenge = dueChallenge();
        const result = resolveAutoSubmitDue(challenge, NOW, deps());

        expect(result).toEqual({
            due: true,
            authorization: {
                trigger: expect.objectContaining({ relativeTarget: 3, clockTarget: 0, desired: 3 }),
                authorizer: 'relative',
                // the literal schedule, lowered against the challenge's close time (15 minutes after NOW)
                resolved: {
                    alignment: 'end',
                    rows: [
                        { count: 2, state: 'known', at: NOW + 900 - 1800 },
                        { count: 3, state: 'known', at: NOW + 900 - 1200 },
                        { count: 4, state: 'known', at: NOW + 900 - 600 },
                    ],
                },
                desired: 3,
                slotsRemaining: 2,
            },
        });
        expect(getSlotsRemaining(challenge)).toBe(2);
    });

    test.each([
        ['the challenge has no id', () => invalid<Challenge>({ close_time: NOW + 600 }), 'skipped'],
        ['the close time is not a number', () => ({ ...dueChallenge(), close_time: NaN }), 'skipped'],
        ['the challenge has closed', () => makeChallenge({ closeIn: -1 }), 'skipped'],
        [
            'no slot is free',
            () => makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 15 * 60 }),
            'skipped',
        ],
        [
            'the target is met',
            () => makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 3600 }),
            'skipped',
        ],
    ] as const)('not due, skipped: %s', (_label, build, status) => {
        expect(resolveAutoSubmitDue(build(), NOW, deps())).toEqual({ due: false, status });
    });

    test.each([
        ['the Auto-Submit toggle is off', () => makeSettings({ autoSubmit: false })],
        ['Manual Only is on', () => makeSettings({ autoSubmit: true, manualPhotosOnly: true })],
    ])('not due, disabled: %s', (_label, settings) => {
        expect(resolveAutoSubmitDue(dueChallenge(), NOW, deps(settings()))).toEqual({ due: false, status: 'disabled' });
    });

    test('not due, no-schedule: the toggle is on but no schedule or clock window exists', () => {
        const settings = makeSettings({ autoSubmit: true, schedule: [] });
        expect(resolveAutoSubmitDue(dueChallenge(), NOW, deps(settings))).toEqual({
            due: false,
            status: 'no-schedule',
        });
    });

    test('a schedule that tops out below the challenge allows logs the warning and is not due', () => {
        const logger = makeLogger();
        const challenge = makeChallenge({
            maxSubmits: 6,
            entries: [{ id: 'e1' }, { id: 'e2' }, { id: 'e3' }, { id: 'e4' }],
            closeIn: 5 * 60,
        });
        const result = resolveAutoSubmitDue(challenge, NOW, { ...deps(), logger });

        expect(result).toEqual({ due: false, status: 'skipped' });
        const warnings = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).warning.mock.calls.map(([message]) => message),
        );
        expect(warnings).toEqual([expect.stringContaining('schedule tops out at 4 entries')]);
    });
});

describe('evaluateEmergencyFill — the state-only stand-downs, shared with the timeline view', () => {
    // This predicate is the single source of truth for "emergency fill would do
    // nothing": the runner below returns 'skipped' on it, and
    // VotingLogic.describeDeadlineActions hides the timeline row (and its desktop
    // notification) on it. Testing it directly is what keeps those two honest.
    const full = () => makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }, { id: 'e2' }] });
    const open = () => makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }] });
    // On-schedule with a slot still free: the first row (target 1) is satisfied
    // at NOW, the second (target 2, T-120s) is still to come — the caught-up
    // state whose stand-down this gate owns.
    const CAUGHT_UP_SCHEDULE = [
        { count: 1, seconds: 1800 },
        { count: 2, seconds: 120 },
    ];

    test('stands down when there is no free slot left', () => {
        expect(evaluateEmergencyFill(full(), 'c1', makeSettings({ autoSubmit: false }), NOW).standDown).toBe(true);
    });

    test('acts when a slot is free and auto-fill is off', () => {
        expect(evaluateEmergencyFill(open(), 'c1', makeSettings({ autoSubmit: false }), NOW).standDown).toBe(false);
    });

    test('stands down when auto-fill is on with no must-include filter and the schedule is caught up', () => {
        // The common configuration — the staggered path owns the fill.
        const gate = evaluateEmergencyFill(
            open(),
            'c1',
            makeSettings({ autoSubmit: true, schedule: CAUGHT_UP_SCHEDULE }),
            NOW,
        );
        expect(gate.standDown).toBe(true);
        expect(gate.probeApplies).toBe(true);
    });

    test('acts when auto-fill is on with no filter and the schedule is BEHIND (entries below target)', () => {
        // The app slept through cycles: the default schedule wants 2 entries by
        // T-10m and only 1 exists, so one pick per cycle cannot catch up inside
        // the window — the batch fills, and the probe must not decide.
        const gate = evaluateEmergencyFill(open(), 'c1', makeSettings({ autoSubmit: true }), NOW);
        expect(gate.standDown).toBe(false);
        expect(gate.probeApplies).toBe(false);
    });

    test('acts when the schedule tops out below what the challenge allows with slots left', () => {
        // Sole row targets 2 of a 4-slot challenge and both entries are in: the
        // schedule is caught up but no later row will ever raise the target, so
        // the slots above it belong to emergency fill.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }] });
        const gate = evaluateEmergencyFill(
            challenge,
            'c1',
            makeSettings({ autoSubmit: true, schedule: [{ count: 2, seconds: 1800 }] }),
            NOW,
        );
        expect(gate.standDown).toBe(false);
        expect(gate.probeApplies).toBe(false);
    });

    test('stands down on an empty schedule with no clock window (the deliberate opt-out)', () => {
        // No schedule and no clock: desired is 0, so the challenge is neither
        // behind nor topped out — the opt-out falls out of the two conditions
        // with no special branch.
        const gate = evaluateEmergencyFill(open(), 'c1', makeSettings({ autoSubmit: true, schedule: [] }), NOW);
        expect(gate.standDown).toBe(true);
    });

    test('counts an active clock-window target in desired', () => {
        // 1_000_000 s epoch is 13:46:40 UTC; the 13:46 window (60 min) is open,
        // so the clock demands every slot regardless of the empty schedule.
        // This is also the state where desired (max) exceeds the schedule's own
        // ceiling (maxTarget 0): the challenge stays behind until it is full,
        // so it must act, never stand down.
        const settings = makeSettings({ autoSubmit: true, schedule: [], autoSubmitTime: ['13:46'] });
        const gate = evaluateEmergencyFill(open(), 'c1', settings, NOW);
        expect(gate.standDown).toBe(false);
        expect(gate.probeApplies).toBe(false);
    });

    test('stands down when a FUTURE clock window will still claim the slots', () => {
        // The schedule is met at its ceiling (2 of a 4-slot challenge) and the
        // 20:00 UTC clock window (next start NOW + 22 400 s) has not opened yet
        // — but it opens before the challenge closes (T-25 000 s), so it will
        // raise the demand then. The window owns those slots: stand down. Pins
        // the nextClockStart >= close_time clause with a non-null start BELOW
        // the close time (the opposite of the active-window case above).
        const settings = makeSettings({
            autoSubmit: true,
            schedule: [{ count: 2, seconds: 86_400 }],
            autoSubmitTime: ['20:00'],
        });
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 25_000 });
        const gate = evaluateEmergencyFill(challenge, 'c1', settings, NOW);
        expect(gate.standDown).toBe(true);
        expect(gate.probeApplies).toBe(true);
    });

    test('acts when a LATER clock window never arrives before the close: topped out through the clock clause', () => {
        // Same top-out shape as the warning, but with a clock window configured:
        // the 20:00 UTC window's next start is NOW + 22 400 s, AFTER the close
        // (T-20 000 s), so it can never raise the demand. The schedule tops out
        // at 2 of a 4-slot challenge with both entries in — the 2 slots above
        // the top are the emergency fill's. Pins the nextClockStart >=
        // close_time clause's TRUE arm (the future-window test above pins the
        // false arm; nulling the clause must fail this test).
        const settings = makeSettings({
            autoSubmit: true,
            schedule: [{ count: 2, seconds: 86_400 }],
            autoSubmitTime: ['20:00'],
        });
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 20_000 });
        const gate = evaluateEmergencyFill(challenge, 'c1', settings, NOW);
        expect(gate.standDown).toBe(false);
        expect(gate.probeApplies).toBe(false);
    });

    test('acts when auto-fill is on but a must-include filter is set', () => {
        const settings = makeSettings({ autoSubmit: true, mustIncludeTags: ['sunset'] });
        expect(evaluateEmergencyFill(open(), 'c1', settings, NOW).standDown).toBe(false);
    });

    test('a non-array truthy mustIncludeTags counts as no filter (corrupt settings blob)', () => {
        // Settings are read back without zod re-validation, so a corrupted value
        // must not be mistaken for an active filter and re-enable the feature.
        const settings = makeSettings({
            autoSubmit: true,
            mustIncludeTags: invalid('sunset'),
            schedule: CAUGHT_UP_SCHEDULE,
        });
        expect(evaluateEmergencyFill(open(), 'c1', settings, NOW).standDown).toBe(true);
    });

    test('an empty-array mustIncludeTags counts as no filter', () => {
        expect(
            evaluateEmergencyFill(
                open(),
                'c1',
                makeSettings({ autoSubmit: true, mustIncludeTags: [], schedule: CAUGHT_UP_SCHEDULE }),
                NOW,
            ).standDown,
        ).toBe(true);
    });

    test.each([
        ['undefined', undefined],
        ['null', null],
    ])('stands down on a challenge with no id (%s)', (_label, challengeId) => {
        // Exactly the runner's own guard, so the view must not advertise a fill
        // the runner would refuse outright. describeDeadlineActions therefore
        // passes the RAW id rather than its ''-normalised one.
        expect(evaluateEmergencyFill(open(), challengeId, makeSettings({ autoSubmit: false }), NOW).standDown).toBe(
            true,
        );
    });

    test.each([
        ['numeric 0', 0],
        ['empty string', ''],
    ])('treats a falsy-but-present id as usable (%s)', (_label, challengeId) => {
        // The guard names undefined/null explicitly rather than testing
        // falsiness, matching maybeEmergencyFillChallenge — widening it to ''
        // would silently stop the runner filling such a challenge.
        expect(evaluateEmergencyFill(open(), challengeId, makeSettings({ autoSubmit: false }), NOW).standDown).toBe(
            false,
        );
    });

    test('hands back the settings it resolved so the runner need not re-read them', () => {
        // Every getEffectiveSetting is an uncached readFileSync + merge; the
        // runner reuses these instead of paying for them twice near a deadline.
        const settings = makeSettings({ autoSubmit: true, mustIncludeTags: ['sunset'], schedule: CAUGHT_UP_SCHEDULE });
        const gate = evaluateEmergencyFill(open(), 'c1', settings, NOW);
        expect(gate).toEqual({
            standDown: false,
            autoSubmitEnabled: true,
            mustIncludeTags: ['sunset'],
            probeApplies: true,
            desired: 1,
            scheduleCatchUp: false,
        });
        // Manual Only, autoSubmit, and the schedule + clock window inside the
        // one trigger read: exactly the reads the verdict needs — the must
        // filter short-circuits the chosen list, so it is never read, and the
        // schedule is not read twice for the top-out ceiling.
        expect(settings.getEffectiveSetting).toHaveBeenCalledTimes(4);
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledTimes(1);
    });

    test('skips the schedule reads while auto-fill is off', () => {
        const settings = makeSettings({ autoSubmit: false });
        evaluateEmergencyFill(open(), 'c1', settings, NOW);
        const keys = settings.getEffectiveSetting.mock.calls.map((call) => call[0]);
        expect(keys).not.toContain('autoSubmitSchedule');
    });

    test('stands down while Manual Only is on, however auto-fill is set', () => {
        const settings = makeSettings({ autoSubmit: false, manualPhotosOnly: true });
        expect(evaluateEmergencyFill(open(), 'c1', settings, NOW)).toEqual({
            standDown: true,
            autoSubmitEnabled: false,
            mustIncludeTags: null,
            probeApplies: false,
            desired: 0,
            scheduleCatchUp: false,
        });
        expect(settings.getEffectiveTagSetting).not.toHaveBeenCalled();
    });

    test('reads no settings at all when it can decide from state alone', () => {
        const settings = makeSettings({ autoSubmit: false });
        expect(evaluateEmergencyFill(full(), 'c1', settings, NOW).standDown).toBe(true);
        expect(settings.getEffectiveSetting).not.toHaveBeenCalled();
        expect(settings.getEffectiveTagSetting).not.toHaveBeenCalled();
    });

    test('an array of blank tags still counts as an active filter', () => {
        // Array.isArray + length is deliberately coarse: the read-only view errs
        // toward showing the row ("may fill") rather than hiding a fill that the
        // runner's own photo probe is the real authority on.
        const settings = makeSettings({ autoSubmit: true, mustIncludeTags: [''] });
        expect(evaluateEmergencyFill(open(), 'c1', settings, NOW).standDown).toBe(false);
    });

    test('reads the must-include list with the challenge OBJECT so title rules apply', () => {
        const settings = makeSettings({ autoSubmit: true, schedule: CAUGHT_UP_SCHEDULE });
        const challenge = open();
        evaluateEmergencyFill(challenge, 'c1', settings, NOW);
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith('mustIncludeTags', challenge);
    });

    test('a challenge missing max_photo_submits and entries counts as no free slot', () => {
        // Both assertions route through the one getSlotsRemaining, so this pins
        // the malformed-data BEHAVIOUR, not agreement between two implementations
        // — there is only one left. The cross-module proof that the timeline view
        // reaches the same verdict lives in describeDeadlineActions.test.ts
        // ('no phantom emergency-fill row when every slot is already full').
        const malformed = invalid<Challenge>({ id: 'c1', close_time: 1_000_000 + 600 });
        expect(getSlotsRemaining(malformed)).toBe(0);
        expect(evaluateEmergencyFill(malformed, 'c1', makeSettings({ autoSubmit: false }), NOW).standDown).toBe(true);
    });

    test('a challenge with an unreadable close time follows the caught-up path without throwing', () => {
        // The relative target needs a finite close time; without one desired is
        // 0, so the challenge is caught up — stand down, and no NaN may leak
        // into the verdict.
        const malformed = invalid<Challenge>({
            id: 'c1',
            close_time: Number.NaN,
            max_photo_submits: 2,
            member: { ranking: { entries: [{ id: 'e1' }] } },
        });
        const gate = evaluateEmergencyFill(
            malformed,
            'c1',
            makeSettings({ autoSubmit: true, schedule: CAUGHT_UP_SCHEDULE }),
            NOW,
        );
        expect(gate).toEqual({
            standDown: true,
            autoSubmitEnabled: true,
            mustIncludeTags: [],
            probeApplies: true,
            desired: 0,
            scheduleCatchUp: false,
        });
    });
});

describe('maybeEmergencyFillChallenge — last-resort fill near deadline', () => {
    test('returns disabled when emergencySubmit is 0 (off)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const getEligiblePhotos = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 0 }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('disabled');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
    });

    test('returns skipped inside the window while Manual Only is on, and submits nothing', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const getEligiblePhotos = jest.fn();
        const submitToChallenge = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300, manualPhotosOnly: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('returns disabled when emergencySubmit is non-numeric', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: invalid(null) }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('disabled');
    });

    test('returns skipped outside the emergency window (T-30m, emergencySubmit 300s)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 30 * 60 });
        const getEligiblePhotos = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
    });

    test('themed search returns nothing → unfiltered fallback + must-relax still fills at the buzzer', async () => {
        // Two fallback layers compose: the Must-tag search ('sunset') returns no
        // photo, so fetchCandidatesForChallenge relaxes to the full library; then
        // the picker's submitWithoutTagMatch:true (forced by emergency fill) relaxes
        // the must-filter so an off-theme photo is submitted rather than no photo.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts && opts.search ? [] : [allowedPhoto('off', ['Cat'])],
        );
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300, mustIncludeTags: ['sunset'] }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', {
            search: 'sunset',
            paginate: true,
            budgetMs: expect.any(Number),
            logLabel: 'autoSubmit',
        });
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' }); // unfiltered fallback
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['off'], 'tok');
    });

    test('every themed hit swapped out → unfiltered fallback still fills at the buzzer', async () => {
        // The highest-stakes consumer of the swapped-aware fallback: behind its
        // schedule target and inside the emergency window, the themed searches
        // surface only the swapped-out photo, so the fetch falls back to the
        // unfiltered walk and the off-theme walk photo fills the slot. The
        // swapped photo the fallback merge carried in is dropped by the
        // pipeline's swapped filter.
        const challenge = makeChallenge({
            maxSubmits: 4,
            entries: [],
            swaps: [{ id: 'swapped' }],
            closeIn: 3 * 60,
        });
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts && opts.search ? [allowedPhoto('swapped', ['Pink'], 9500)] : [allowedPhoto('off', ['Cat'], 9000)],
        );
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', {
            paginate: true,
            logLabel: 'autoSubmit',
            readState: { firstPageFailed: false, truncated: false },
        });
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['off'], 'tok');
    });

    test('probe-applies shape: caught up, must filter, all themed hits swapped — merge keeps the probe standing down', async () => {
        // The probe consumes the post-swapped-filter eligible set, which the
        // fallback merge keeps populated: the chosen photo that was swapped out
        // and is the sole themed hit survives the pipeline filter (chosen
        // re-allow) because the merge carries it, so the probe picks it and
        // emergency fill stands down — the staggered path can fill the slot.
        // Without the merge the pool would hold only the off-theme walk photo;
        // with submitWithoutTagMatch off the probe's must filter would empty
        // its pick and emergency fill would submit instead of standing down.
        const challenge = makeChallenge({
            maxSubmits: 4,
            entries: [{ id: 'e1' }],
            swaps: [{ id: 'swapped' }],
            closeIn: 3 * 60,
        });
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts && opts.search ? [allowedPhoto('swapped', ['Pink'], 9500)] : [allowedPhoto('off', ['Cat'], 9000)],
        );
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                schedule: [],
                mustIncludeTags: ['pink'],
                submitWithoutTagMatch: false,
                chosenPhotos: ['swapped'],
            }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        // Guard against vacuous passing: the run must reach the network and
        // the fallback walk before the probe can stand down — a state-only
        // stand-down ahead of the fetch would otherwise pass with the merge
        // deleted.
        const walkCalls = getEligiblePhotos.mock.calls.filter(([, , opts]) => !opts?.search);
        expect(getEligiblePhotos).toHaveBeenCalled();
        expect(walkCalls.length).toBeGreaterThan(0);
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('resolves tag lists via getEffectiveTagSetting with the full challenge (enables title rules)', async () => {
        // Wiring guard: emergency fill must resolve tags by challenge (title), not id.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const settings = makeSettings({ autoSubmit: false, emergencySubmit: 300 });
        await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings,
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith('mustIncludeTags', challenge);
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith('shouldIncludeTags', challenge);
    });

    test('returns skipped when challenge already closed', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: -10 });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });

    test('auto-fill OFF, in window: fills ALL empty slots in one submission', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2'), allowedPhoto('p3'), allowedPhoto('p4')]);
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(4);
    });

    test('auto-fill OFF, must tags set with a match: prefers the matching photo', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 3 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: false,
                emergencySubmit: 300,
                mustIncludeTags: ['sunset'],
                submitWithoutTagMatch: false,
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('match', ['Sunset']), allowedPhoto('other', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        // 1 empty slot; the must-include preference is honored when a match exists,
        // even though emergency fill forces submitWithoutTagMatch on as a fallback.
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['match'], 'tok');
    });

    test('auto-fill ON, must tags set with no match and fallback off: relaxes filter and submits', async () => {
        // On-schedule (sole due row already satisfied, a later row to come), so
        // the probe decides — and with no matching photo it lets the batch
        // relax the filter rather than leave the slot empty.
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 3 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                emergencySubmit: 300,
                mustIncludeTags: ['sunset'],
                submitWithoutTagMatch: false,
                schedule: [
                    { count: 1, seconds: 1800 },
                    { count: 2, seconds: 120 },
                ],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        // 1 empty slot; the must-include filter is relaxed so the non-matching photo is used.
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
    });

    test('auto-fill ON, tags match: stands down so it never double-fills', async () => {
        // On-schedule (the sole due row is satisfied at T-3m, the T-2m row still
        // to come), so the staggered path owns the challenge and the probe sees
        // a matching photo it can still pick.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 3 * 60 });
        const submitToChallenge = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                emergencySubmit: 300,
                mustIncludeTags: ['sunset'],
                schedule: [
                    { count: 1, seconds: 1800 },
                    { count: 4, seconds: 120 },
                ],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Sunset'])]),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('auto-fill ON, no tag filter: stands down without fetching photos while the schedule is caught up', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 3 * 60 });
        const getEligiblePhotos = jest.fn();
        const submitToChallenge = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                emergencySubmit: 300,
                schedule: [
                    { count: 1, seconds: 1800 },
                    { count: 4, seconds: 120 },
                ],
            }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        // Common config, caught up: normal auto-fill owns it, so emergency fill
        // must not burn an API call fetching eligible photos it would only discard.
        expect(getEligiblePhotos).not.toHaveBeenCalled();
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('auto-fill ON, no filter, schedule BEHIND inside the window: one batch fills every slot, no probe', async () => {
        // The user's scenario: the renderer was throttled through its staggered
        // submits, so the schedule wants 4 entries by T-3m and none exist. The
        // eligible pool holds an on-theme photo the staggered path could still
        // pick — a probe that consulted it would stand down — yet the batch
        // fills directly: behind schedule, the probe never applies.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const logger = makeLogger();
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, emergencySubmit: 300 }),
            logger,
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([
                    allowedPhoto('p1', ['Pink']),
                    allowedPhoto('p2', ['Misc']),
                    allowedPhoto('p3', ['Misc']),
                    allowedPhoto('p4', ['Misc']),
                ]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(4);
        // The shortfall the batch cleared is named in the success log.
        const successes = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([m]) => m),
        );
        expect(successes).toEqual([expect.stringContaining('(0 of 4 target entries in)')]);
    });

    test('auto-fill ON, must tags set, schedule BEHIND inside the window: fills directly, no probe', async () => {
        // Behind schedule the probe never applies, filter or not: the eligible
        // pool holds must-tag matches the probe would pick (standing down), yet
        // the batch fills every slot — one pick per cycle cannot clear the
        // shortfall. (The must filter stays hard within the batch, so the pool
        // is all-matching: the picker only relaxes when nothing matches.)
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const logger = makeLogger();
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, emergencySubmit: 300, mustIncludeTags: ['pink'] }),
            logger,
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([
                    allowedPhoto('m1', ['Pink']),
                    allowedPhoto('m2', ['Pink']),
                    allowedPhoto('m3', ['Pink']),
                    allowedPhoto('m4', ['Pink']),
                ]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(4);
        // The filter path keeps the plain wording: no shortfall note.
        const successes = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([m]) => m),
        );
        expect(successes).toEqual([expect.stringContaining('near deadline')]);
        expect(successes[0]).not.toContain('target entries in');
    });

    test('auto-fill ON, Submit Only Chosen with a list, schedule BEHIND inside the window: fills directly, no probe', async () => {
        // Same bypass for the chosen-only filter: the list has a usable photo
        // the probe would submit (standing down), but behind schedule the batch
        // fills every slot and ranks the chosen photo first.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const logger = makeLogger();
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                emergencySubmit: 300,
                chosenPhotos: ['p1'],
                chosenPhotosOnly: true,
            }),
            logger,
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2'), allowedPhoto('p3'), allowedPhoto('p4')]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(4);
    });

    test('auto-fill ON, schedule TOPPED OUT with entries at target inside the window: fills the slots above the top', async () => {
        // Sole row targets 2 of a 4-slot challenge and both entries are in: the
        // schedule can never demand more, so the 2 remaining slots belong to
        // emergency fill — submitted in one batch, without the probe.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { id: 'e2' }], closeIn: 3 * 60 });
        const logger = makeLogger();
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                emergencySubmit: 300,
                schedule: [{ count: 2, seconds: 1800 }],
            }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p3'), allowedPhoto('p4')]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(2);
        // Caught up but topped out: the note names the met target, not a shortfall.
        const successes = logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([m]) => m),
        );
        expect(successes).toEqual([expect.stringContaining('(2 of 2 target entries in)')]);
    });

    test('auto-fill ON, no filter, schedule behind but OUTSIDE the window: skipped', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 30 * 60 });
        const getEligiblePhotos = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
    });

    test('auto-fill ON, must tags set but submitWithoutTagMatch on: stands down (staggered path has a fallback)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 3 * 60 });
        const submitToChallenge = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                emergencySubmit: 300,
                mustIncludeTags: ['sunset'],
                // submitWithoutTagMatch defaults true → the picker relaxes, so the
                // normal staggered path can still fill the slot. Emergency stands down.
                schedule: [
                    { count: 1, seconds: 1800 },
                    { count: 4, seconds: 120 },
                ],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('fires at the exact window boundary (secondsRemaining === emergencySubmit)', async () => {
        // Window guard is `secondsRemaining > emergencySubmit` → the exact
        // boundary is inside the window, mirroring the staggered fill convention.
        const challenge = makeChallenge({ maxSubmits: 2, entries: [], closeIn: 5 * 60 });
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2')]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(2);
    });

    test("an empty-string id still fills — the shared gate must not widen the runner's no-id guard", async () => {
        // Regression guard: the runner's own guard rejects only undefined/null,
        // so '' reaches the fill. The gate is shared with the read-only timeline
        // view, which normalises a missing id to '' — teaching the gate to treat
        // '' as "no id" would silently stop filling such a challenge here.
        const challenge = makeChallenge({ id: '', maxSubmits: 2, entries: [], closeIn: 3 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalled();
    });

    test('returns skipped when no slots remaining (does not fetch photos)', async () => {
        const challenge = makeChallenge({ maxSubmits: 1, entries: [{ id: 'e1' }], closeIn: 3 * 60 });
        const getEligiblePhotos = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
        expect(getEligiblePhotos).not.toHaveBeenCalled();
    });

    test('returns no-eligible-photos when triggered but nothing to submit', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const submitToChallenge = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([]),
            submitToChallenge,
        });
        expect(result).toBe('no-eligible-photos');
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('returns error when getEligiblePhotos throws', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockRejectedValue(new Error('network')),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('error');
    });

    test('returns error when submit returns ok=false', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: false, raw: null }),
        });
        expect(result).toBe('error');
    });

    test('returns error when submit throws (Error and non-Error are both caught)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const errResult = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockRejectedValue(new Error('boom')),
        });
        expect(errResult).toBe('error');

        const nonErrResult = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockRejectedValue('string-not-error'),
        });
        expect(nonErrResult).toBe('error');
    });

    test('returns skipped when challenge has no id', async () => {
        const result = await maybeEmergencyFillChallenge(invalid({ title: 'orphan' }), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result).toBe('skipped');
    });
});

describe('fillChallengeNow — manual fill', () => {
    test("mode='one' submits exactly 1 photo regardless of slots remaining", async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2'), allowedPhoto('p3')]),
            submitToChallenge,
        });
        expect(result.success).toBe(true);
        expect(result.submitted).toBe(1);
        expect(result.skipped).toBe(3);
        expect(submitToChallenge).toHaveBeenCalledWith('c1', expect.arrayContaining([expect.any(String)]), 'tok');
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(1);
    });

    test("mode='all' submits up to slotsRemaining in one batch", async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 86400 });
        const submitToChallenge = jest
            .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
            .mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await fillChallengeNow(challenge, 'tok', 'all', {
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2'), allowedPhoto('p3'), allowedPhoto('p4')]),
            submitToChallenge,
        });
        expect(result.success).toBe(true);
        expect(result.submitted).toBe(3);
        expect(result.skipped).toBe(0);
        expect(submitToChallenge.mock.calls[0][1]).toHaveLength(3);
    });

    test('manual ignores autoSubmit toggle (operates on disabled challenges)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            logger: makeLogger(),
            // No settings module passed — proves manual doesn't read it.
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(result.success).toBe(true);
        expect(result.submitted).toBe(1);
    });

    test('no slots remaining → success with 0 submissions, no API calls', async () => {
        const challenge = makeChallenge({ maxSubmits: 1, entries: [{ id: 'e1' }], closeIn: 86400 });
        const getEligiblePhotos = jest.fn();
        const submitToChallenge = jest.fn();
        const result = await fillChallengeNow(challenge, 'tok', 'all', {
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result.success).toBe(true);
        expect(result.submitted).toBe(0);
        expect(getEligiblePhotos).not.toHaveBeenCalled();
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('no eligible photos → success=false with skipped count + error', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'all', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([]),
            submitToChallenge: jest.fn(),
        });
        expect(result.success).toBe(false);
        expect(result.submitted).toBe(0);
        expect(result.skipped).toBe(4);
        expect(result.error).toMatch(/no eligible photos/i);
    });

    test('submit ok=false with no body → success=false with the submit-unclear code', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: false, raw: null }),
        });
        expect(result.success).toBe(false);
        expect(result.submitted).toBe(0);
        expect(result.skipped).toBe(4);
        expect(result.error).toBe('submit-unclear');
    });

    test('submit ok=false with a refusal body → success=false with the rejection text', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: false, raw: { success: false, message: 'nope' } }),
        });
        expect(result.success).toBe(false);
        expect(result.error).toBe('Submit rejected: nope');
    });

    test('submit throws → success=false with the submit-unclear code', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockRejectedValue(new Error('boom')),
        });
        expect(result.success).toBe(false);
        expect(result.error).toBe('submit-unclear');
    });

    test('returns invalid-challenge when challenge has no id', async () => {
        const result = await fillChallengeNow(invalid({ title: 'orphan' }), 'tok', 'one', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn(),
            submitToChallenge: jest.fn(),
        });
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/invalid challenge/i);
    });

    test('getEligiblePhotos throws → returns success=false with skipped count + error', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'all', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockRejectedValue(new Error('network down')),
            submitToChallenge: jest.fn(),
        });
        expect(result.success).toBe(false);
        expect(result.skipped).toBe(3);
        expect(result.error).toBe('network down');
    });

    test.each([[{}], [null]])('getEligiblePhotos throws non-Error %p → uses fallback message', async (thrown) => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockRejectedValue(thrown),
            submitToChallenge: jest.fn(),
        });
        expect(result.success).toBe(false);
        expect(result.error).toBe('Failed to fetch photos');
    });

    test.each([[{}], [null]])(
        'submitToChallenge throws non-Error %p → still the submit-unclear code',
        async (thrown) => {
            const challenge = makeChallenge({ maxSubmits: 2, entries: [], closeIn: 86400 });
            const result = await fillChallengeNow(challenge, 'tok', 'one', {
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
                submitToChallenge: jest.fn().mockRejectedValue(thrown),
            });
            expect(result.success).toBe(false);
            expect(result.error).toBe('submit-unclear');
        },
    );

    test('mustIncludeTags gates manual fill when submitWithoutTagMatch is off', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const submitToChallenge = jest.fn();
        const result = await fillChallengeNow(challenge, 'tok', 'all', {
            settings: makeSettings({ mustIncludeTags: ['mountain'], submitWithoutTagMatch: false }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat']), allowedPhoto('p2', ['Sky'])]),
            submitToChallenge,
        });
        expect(result.success).toBe(false);
        // Candidates existed but the must-filter removed them all → the error
        // names the filter rather than the generic "no eligible photos".
        expect(result.error).toMatch(/must include tags/i);
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('manual fill falls back (default) when no photo matches the must tags', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            // submitWithoutTagMatch defaults true
            settings: makeSettings({ mustIncludeTags: ['mountain'] }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat']), allowedPhoto('p2', ['Sky'])]),
            submitToChallenge,
        });
        expect(result.success).toBe(true);
        expect(result.submitted).toBe(1);
        expect(submitToChallenge).toHaveBeenCalled();
    });

    test('generic "no eligible photos" message when there were no candidates at all', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'all', {
            settings: makeSettings({ mustIncludeTags: ['mountain'], submitWithoutTagMatch: false }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([]),
            submitToChallenge: jest.fn(),
        });
        expect(result.success).toBe(false);
        expect(result.error).toMatch(/no eligible photos/i);
    });

    test('shouldIncludeTags re-orders manual pick', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 86400 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        await fillChallengeNow(challenge, 'tok', 'one', {
            settings: makeSettings({ shouldIncludeTags: ['sunset'] }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('themed', ['Pink']), allowedPhoto('preferred', ['Sunset'])]),
            submitToChallenge,
        });
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['preferred'], 'tok');
    });

    test('null tag settings degrade to no-filter (not crash)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        // settings.getEffectiveSetting can legitimately return null when no
        // global default is wired; the picker must treat it as "no filter".
        const settings = invalid<FillSettings>({
            getEffectiveSetting: jest.fn((key: string) => {
                if (key === 'mustIncludeTags') return null;
                if (key === 'shouldIncludeTags') return null;
                return null;
            }),
            getEffectiveTagSetting: jest.fn(() => null),
        });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            settings,
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Cat'])]),
            submitToChallenge,
        });
        expect(result.success).toBe(true);
        expect(result.submitted).toBe(1);
    });

    test('omitting settings emits a debug log on the degradation path', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const debug = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: jest.fn(() => ({
                info: jest.fn(),
                warning: jest.fn(),
                success: jest.fn(),
                error: jest.fn(),
                debug,
            })),
            challengeTag: (c: Challenge) => `[${c.id}]`,
        });
        await fillChallengeNow(challenge, 'tok', 'one', {
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(debug).toHaveBeenCalledWith(expect.stringMatching(/settings module not provided/), null);
    });
});

describe('submitPickedPhotos — the photos the user picked', () => {
    const picked = (submitToChallenge: jest.MockedFunction<SubmitToChallenge>, logger = makeLogger()) => ({
        logger,
        submitToChallenge,
    });
    const submit = () => jest.fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>();
    const logged = (logger: MockFillLogger, method: 'info' | 'success' | 'warning') =>
        logger.withCategory.mock.results.flatMap((r) =>
            (r.value as jest.MockedObject<CategoryLogger>)[method].mock.calls.map(([message]) => message),
        );

    test('sends exactly the picked ids in one request and reports the count', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 86400 });
        const submitToChallenge = submit().mockResolvedValue({ ok: true, raw: { success: true } });
        const logger = makeLogger();
        const result = await submitPickedPhotos(challenge, 'tok', ['p2', 'p1'], picked(submitToChallenge, logger));
        expect(result).toEqual({ success: true, submitted: 2 });
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p2', 'p1'], 'tok');
        expect(logged(logger, 'success')).toEqual([
            'manualFill: submitted 2 picked entries for [Challenge c1: Pink In Nature]',
        ]);
    });

    test('refuses a pick larger than the open slots, sending nothing', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 86400 });
        const submitToChallenge = submit();
        const result = await submitPickedPhotos(challenge, 'tok', ['p1', 'p2'], picked(submitToChallenge));
        expect(result).toEqual({ success: false, submitted: 0, error: 'not-enough-slots' });
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('refuses a photo that is already entered, whether the entry id is a number or a string', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 12345 }], closeIn: 86400 });
        const submitToChallenge = submit();
        const result = await submitPickedPhotos(challenge, 'tok', ['p1', '12345'], picked(submitToChallenge));
        expect(result).toEqual({ success: false, submitted: 0, error: 'already-entered' });
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('a refusal with a body is submit-rejected: the reason is logged, never returned', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, closeIn: 86400 });
        const submitToChallenge = submit().mockResolvedValue({
            ok: false,
            raw: invalid({ message: 'Photo not allowed' }),
        });
        const logger = makeLogger();
        const result = await submitPickedPhotos(challenge, 'tok', ['p1'], picked(submitToChallenge, logger));
        expect(result).toEqual({ success: false, submitted: 0, error: 'submit-rejected' });
        expect(logged(logger, 'warning')).toEqual([
            'manualFill: submit rejected for [Challenge c1: Pink In Nature]: Photo not allowed',
        ]);
    });

    test('no body at all is submit-unclear: the request may have landed', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, closeIn: 86400 });
        const submitToChallenge = submit().mockResolvedValue({ ok: false, raw: null });
        const logger = makeLogger();
        const result = await submitPickedPhotos(challenge, 'tok', ['p1'], picked(submitToChallenge, logger));
        expect(result).toEqual({ success: false, submitted: 0, error: 'submit-unclear' });
        expect(logged(logger, 'warning')).toEqual([
            'manualFill: submit got no answer for [Challenge c1: Pink In Nature]',
        ]);
    });

    test('a throw is submit-unclear too', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, closeIn: 86400 });
        const submitToChallenge = submit().mockRejectedValue(new Error('socket hang up'));
        const logger = makeLogger();
        const result = await submitPickedPhotos(challenge, 'tok', ['p1'], picked(submitToChallenge, logger));
        expect(result).toEqual({ success: false, submitted: 0, error: 'submit-unclear' });
        expect(logged(logger, 'warning')).toEqual([
            'manualFill: submit threw for [Challenge c1: Pink In Nature]: socket hang up',
        ]);
    });

    test('a throw with no message is still logged', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, closeIn: 86400 });
        const submitToChallenge = submit().mockRejectedValue('boom');
        const logger = makeLogger();
        await submitPickedPhotos(challenge, 'tok', ['p1'], picked(submitToChallenge, logger));
        expect(logged(logger, 'warning')).toEqual([
            'manualFill: submit threw for [Challenge c1: Pink In Nature]: boom',
        ]);
    });

    test('never logs the picked ids', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 86400 });
        const logger = makeLogger();
        await submitPickedPhotos(
            challenge,
            'tok',
            ['secretid'],
            picked(submit().mockResolvedValue({ ok: true, raw: {} }), logger),
        );
        await submitPickedPhotos(challenge, 'tok', ['e1'], picked(submit(), logger));
        expect(JSON.stringify(logged(logger, 'info'))).not.toContain('secretid');
        expect(JSON.stringify(logged(logger, 'success'))).not.toContain('secretid');
    });
});

describe('submitNewEntryForAction — fill-new for boost/turbo', () => {
    test('submits one photo and returns its id on success', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }] });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const getEligiblePhotos = jest.fn().mockResolvedValue([allowedPhoto('p1', ['Pink'])]);
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toEqual({ ok: true, imageId: 'p1', reason: 'submitted' });
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
    });

    test('submits the visually re-ranked photo', async () => {
        const challenge = makeChallenge({ title: 'Glorious Green Leaves', maxSubmits: 4, entries: [{ id: 'e1' }] });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('island', ['Pink']), allowedPhoto('leaves', ['Pink'])]),
            submitToChallenge,
            rankVisually: jest.fn().mockResolvedValue(['leaves']),
        });
        expect(result).toEqual({ ok: true, imageId: 'leaves', reason: 'submitted' });
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['leaves'], 'tok');
    });

    test('resolves tag lists via getEffectiveTagSetting with the full challenge (enables title rules)', async () => {
        // Wiring guard: fill-new must resolve tags by challenge (title), not id.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [] });
        const settings = makeSettings();
        await submitNewEntryForAction(challenge, 'tok', {
            settings,
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1', ['Pink'])]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith('mustIncludeTags', challenge);
        expect(settings.getEffectiveTagSetting).toHaveBeenCalledWith('shouldIncludeTags', challenge);
    });

    test('honors Must Include Tags when picking the photo', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [] });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([allowedPhoto('cat', ['Cat']), allowedPhoto('dog', ['Dog'])]);
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings({ mustIncludeTags: ['dog'], submitWithoutTagMatch: false }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result.ok).toBe(true);
        expect(result.imageId).toBe('dog');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['dog'], 'tok');
    });

    test('returns no-slots without submitting when the challenge is full', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }, { id: 'e2' }] });
        const submitToChallenge = jest.fn();
        const getEligiblePhotos = jest.fn();
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toEqual({ ok: false, imageId: null, reason: 'no-slots' });
        expect(getEligiblePhotos).not.toHaveBeenCalled();
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('returns no-eligible when the picker finds nothing to submit', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [] });
        const submitToChallenge = jest.fn();
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([]),
            submitToChallenge,
        });
        expect(result).toEqual({ ok: false, imageId: null, reason: 'no-eligible' });
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('returns fetch-error when eligible-photos lookup throws', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [] });
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockRejectedValue(new Error('network down')),
            submitToChallenge: jest.fn(),
        });
        expect(result).toEqual({ ok: false, imageId: null, reason: 'fetch-error' });
    });

    test('returns submit-failed when the submit responds ok=false', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [] });
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: false, raw: null }),
        });
        expect(result).toEqual({ ok: false, imageId: null, reason: 'submit-failed' });
    });

    test('returns submit-failed when the submit throws', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [] });
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockRejectedValue(new Error('boom')),
        });
        expect(result).toEqual({ ok: false, imageId: null, reason: 'submit-failed' });
    });
});

describe('reflectNewEntry — same-cycle slot accounting', () => {
    test('appends a non-conflicting entry and consumes a slot', () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }] });
        expect(getSlotsRemaining(challenge)).toBe(3);
        reflectNewEntry(challenge, 'new-1');
        expect(getSlotsRemaining(challenge)).toBe(2);
        const added = challenge.member!.ranking!.entries!.at(-1);
        expect(added).toEqual({ id: 'new-1', turbo: false, boosted: false, boost: -1, boosting: false });
    });

    test('coerces a numeric id to a string', () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [] });
        reflectNewEntry(challenge, 12345);
        expect(challenge.member!.ranking!.entries![0].id).toBe('12345');
    });

    test('drops the photo chooser’s cached listing of that challenge: what it accepts changed with its entries', () => {
        const cache =
            require('../../src/ts/core/services/libraryCache') as typeof import('../../src/ts/core/services/libraryCache');
        const challenge: Partial<Challenge> = { id: 'c1', max_photo_submits: 4, member: { ranking: { entries: [] } } };
        cache.writeListing('c1', {
            photos: [],
            memberId: null,
            wonIds: [],
            wonCount: 0,
            truncated: false,
            nextStart: 0,
            allowedKnown: true,
            readAtMs: Date.now(),
        });
        cache.writeListing('c2', {
            photos: [],
            memberId: null,
            wonIds: [],
            wonCount: 0,
            truncated: false,
            nextStart: 0,
            allowedKnown: true,
            readAtMs: Date.now(),
        });
        reflectNewEntry(challenge, 'new-1');
        expect(cache.readFresh('c1')).toBeNull();
        expect(cache.readFresh('c2')).not.toBeNull();
        cache.clearLibraryCache();
    });

    test('creates the entries array when ranking has none', () => {
        const challenge: Partial<Challenge> = { id: 'c1', max_photo_submits: 4, member: { ranking: {} } };
        reflectNewEntry(challenge, 'new-1');
        expect(challenge.member!.ranking!.entries).toEqual([
            { id: 'new-1', turbo: false, boosted: false, boost: -1, boosting: false },
        ]);
    });

    test('is a no-op when ranking is missing or imageId is falsy', () => {
        const noRanking: Partial<Challenge> = { id: 'c1', member: {} };
        expect(() => reflectNewEntry(noRanking, 'x')).not.toThrow();
        expect(noRanking.member!.ranking).toBeUndefined();

        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }] });
        reflectNewEntry(challenge, null);
        expect(challenge.member!.ranking!.entries).toHaveLength(1); // unchanged
    });
});

describe('reflect-on-submit — auto-fill consumes the slot it just used', () => {
    test('maybeAutoFillChallenge reflects the submitted entry locally', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        expect(getSlotsRemaining(challenge)).toBe(1);
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(result).toBe('submitted');
        expect(getSlotsRemaining(challenge)).toBe(0);
        expect(challenge.member!.ranking!.entries!.at(-1)).toEqual({
            id: 'p1',
            turbo: false,
            boosted: false,
            boost: -1,
            boosting: false,
        });
    });

    test('a second same-cycle call returns skipped (no double-submit on stale slots)', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const deps = {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge,
        };
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('submitted');
        // Slot now consumed locally → the second pass sees 0 slots and stands down.
        expect(await maybeAutoFillChallenge(challenge, 'tok', NOW, deps)).toBe('skipped');
        expect(submitToChallenge).toHaveBeenCalledTimes(1);
    });

    test('does NOT reflect on submit failure (entries untouched)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 5 * 60 });
        const before = challenge.member!.ranking!.entries!.length;
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: false, raw: null }),
        });
        expect(result).toBe('error');
        expect(challenge.member!.ranking!.entries).toHaveLength(before);
    });

    test('maybeEmergencyFillChallenge does NOT reflect when a multi-photo submit fails', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: false, raw: null }),
        });
        expect(result).toBe('error');
        expect(challenge.member!.ranking!.entries).toHaveLength(0);
    });

    test('submitNewEntryForAction does NOT reflect on success — the orchestrator callers own that', async () => {
        // Exactly-once contract, producer side: votingOrchestrator calls
        // autoFill.reflectNewEntry(challenge, filled.imageId) after a
        // successful fill-new. If submitNewEntryForAction ever reflected
        // internally too, those callers would append the entry TWICE,
        // corrupting getSlotsRemaining and boost/turbo entry selection for
        // the rest of the pass. The caller side is pinned in
        // tests/services/votingOrchestrator.test.ts.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }] });
        const result = await submitNewEntryForAction(challenge, 'tok', {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(result).toEqual({ ok: true, imageId: 'p1', reason: 'submitted' });
        // Entries untouched: still only the pre-existing entry.
        expect(challenge.member!.ranking!.entries).toEqual([{ id: 'e1' }]);
        // The caller's single reflect is what consumes the slot — exactly once.
        reflectNewEntry(challenge, result.imageId);
        expect(challenge.member!.ranking!.entries!.filter((e) => e.id === 'p1')).toHaveLength(1);
        expect(getSlotsRemaining(challenge)).toBe(2);
    });

    test('maybeEmergencyFillChallenge reflects every submitted entry', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 3 * 60 });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2'), allowedPhoto('p3'), allowedPhoto('p4')]),
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });
        expect(result).toBe('submitted');
        expect(getSlotsRemaining(challenge)).toBe(0);
        expect(challenge.member!.ranking!.entries).toHaveLength(4);
        expect(challenge.member!.ranking!.entries!.map((e) => e.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
    });
});

describe('fetchCandidatesForChallenge — theme-narrowed fetch', () => {
    test('a bare Seat result does not hide a Couch in the unfiltered library', async () => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts.search === 'seat'
                ? [allowedPhoto('politics', ['Seat', 'Government'])]
                : opts.search
                  ? []
                  : [allowedPhoto('couch', ['Couch'])],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({
                id: 'c1',
                title: 'Have A Seat',
                welcome_message: 'Capture anything that is related to sitting.',
            }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((photo) => photo.id)).toContain('couch');
    });

    test.each([
        { labels: ['Chair'], tags: [], fallback: false },
        { labels: ['Chair', 'Government'], tags: [], fallback: true },
        { labels: ['Chair', 'Parliament'], tags: [], fallback: true },
        { labels: ['Committee Chair', 'Government'], tags: [], fallback: true },
        { labels: ['Judicial Bench'], tags: [], fallback: true },
        { labels: ['Parliament Chair'], tags: [], fallback: true },
        { labels: ['Committee Chair', 'Architecture'], tags: [], fallback: true },
        { labels: ['Judicial Bench', 'Interior'], tags: [], fallback: true },
        { labels: ['Government Chair'], tags: [], fallback: true },
        { labels: ['Government Office Chair'], tags: [], fallback: false },
        { labels: ['Rocking Chair', 'Government'], tags: [], fallback: false },
        { labels: ['Sitting Bull'], tags: [], fallback: true },
        { labels: ['Seat', 'Government'], tags: ['seat'], fallback: false },
    ])('seating search fallback is $fallback for $labels with tags $tags', async ({ labels, tags, fallback }) => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts.search === 'seat'
                ? [allowedPhoto('hit', labels)]
                : opts.search
                  ? []
                  : [allowedPhoto('fallback', ['Couch'])],
        );
        await fetchCandidatesForChallenge(
            invalid({
                id: 'c1',
                title: 'Have A Seat',
                welcome_message: 'Capture anything that is related to sitting.',
            }),
            'tok',
            { mustIncludeTags: tags },
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(getEligiblePhotos.mock.calls.some(([, , opts]) => !opts.search)).toBe(fallback);
    });

    test('searches portrait terms instead of camera equipment for eye contact', async () => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) => {
            if (/camera|lens/i.test(opts.search ?? ''))
                return [allowedPhoto('equipment', ['Camera', 'Camera Lens', 'Electronics'], 17000)];
            if (opts.search === 'portrait') return [allowedPhoto('portrait', ['Portrait', 'Person', 'Face'], 100)];
            return [];
        });
        const out = await fetchCandidatesForChallenge(
            invalid({
                id: 'c1',
                title: 'Facing The Camera',
                url: 'facing-the-camera2',
                welcome_message:
                    'For this challenge share your best photos where the subject is looking at the camera. I think that the most powerful photos are those where the viewer has direct eye-contact with the subject.',
            }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((p) => p.id)).toEqual(['portrait']);
        const searches = getEligiblePhotos.mock.calls.map(([, , opts]) => opts.search);
        expect(searches).toEqual(expect.arrayContaining(['portrait', 'face', 'person']));
        expect(searches.join(' ')).not.toMatch(/camera|lens/i);
    });
    test('tries the API default order when vote-sorted photos are all ineligible', async () => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts.order === 'default'
                ? [allowedPhoto('new')]
                : [{ id: 'old', permission: { allowed: false, message: 'Unavailable due to challenge brief' } }],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1', title: 'Photo of the Week!' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger(), logLabel: 'join' },
        );
        // The default order leads; the ineligible vote-sorted photo trails (the
        // walk merge keeps byVotes when byDefault runs) — the picker drops it.
        expect(out.map((p) => p.id)).toEqual(['new', 'old']);
        expect(getEligiblePhotos).toHaveBeenNthCalledWith(1, 'c1', 'tok', { paginate: true, logLabel: 'join' });
        expect(getEligiblePhotos).toHaveBeenNthCalledWith(2, 'c1', 'tok', { order: 'default', logLabel: 'join' });
    });

    test('searches per derived term and returns the deduped union', async () => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) => {
            if (opts && opts.search === 'cat') return [allowedPhoto('p1', ['Cat']), allowedPhoto('shared', ['Pet'])];
            if (opts && opts.search === 'dog') return [allowedPhoto('p2', ['Dog']), allowedPhoto('shared', ['Pet'])];
            return [];
        });
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1' }),
            'tok',
            { mustIncludeTags: ['cat', 'dog'] },
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((p) => p.id).sort()).toEqual(['p1', 'p2', 'shared']);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', {
            search: 'cat',
            paginate: true,
            budgetMs: expect.any(Number),
            logLabel: 'autoSubmit',
        });
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', {
            search: 'dog',
            paginate: true,
            budgetMs: expect.any(Number),
            logLabel: 'autoSubmit',
        });
        // Search produced allowed candidates → the unfiltered fallback is not used.
        expect(getEligiblePhotos).not.toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' });
    });

    test('falls back to the unfiltered library when every search is empty', async () => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts && opts.search ? [] : [allowedPhoto('full', ['Misc'])],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1', title: 'Pink In Nature' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((p) => p.id)).toEqual(['full']);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', {
            search: 'pink',
            paginate: true,
            budgetMs: expect.any(Number),
            logLabel: 'autoSubmit',
        });
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' }); // unfiltered fallback
    });

    test('searches related existing tags before the truncated whole-library fallback', async () => {
        const lexicon = require('../../src/ts/core/services/semantic/lexicon') as typeof lexiconModule;
        const related = jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['church', 'altar']);
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts.search === 'church' ? [allowedPhoto('church', ['Religion'])] : [],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1', title: 'History vs Religion' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(related).toHaveBeenCalledWith(['religion', 'history']);
        expect(out.map((p) => p.id)).toEqual(['church']);
        expect(getEligiblePhotos).not.toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' });
        related.mockRestore();
    });

    test('includes related tags when an exact title tag already has a candidate', async () => {
        const lexicon = require('../../src/ts/core/services/semantic/lexicon') as typeof lexiconModule;
        const related = jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['church', 'altar']);
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) => {
            if (opts.search === 'history') return [allowedPhoto('history', ['History'])];
            if (opts.search === 'church') return [allowedPhoto('church', ['Church'])];
            if (opts.search === 'altar') return [allowedPhoto('church', ['Church', 'Altar'])];
            return [];
        });
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1', title: 'History vs Religion' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((photo) => photo.id)).toEqual(['history', 'church']);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', expect.objectContaining({ search: 'church' }));
        expect(getEligiblePhotos).not.toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' });
        related.mockRestore();
    });

    test('uses the whole library when related tags also have no eligible photos', async () => {
        const lexicon = require('../../src/ts/core/services/semantic/lexicon') as typeof lexiconModule;
        const related = jest.spyOn(lexicon, 'relatedSearchTerms').mockReturnValue(['church']);
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts.search ? [] : [allowedPhoto('fallback', ['Portrait'])],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1', title: 'History vs Religion' }),
            'tok',
            {},
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((p) => p.id)).toEqual(['fallback']);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' });
        related.mockRestore();
    });

    // The themed-search-empty fallback is the path that may submit an off-theme
    // photo. How loudly it logs must depend on WHERE the search terms came from:
    // the user's own tags failing to match is actionable and warrants a warning,
    // but a challenge TITLE failing to match is routine (vision labels are concrete
    // nouns, titles are abstract) and must stay at debug — otherwise every user who
    // never configured tags gets warnings on the common path and learns to ignore
    // them, which would bury the case that actually matters.
    describe('themed-search-empty fallback — always warns, reason depends on the term source', () => {
        // makeLogger() returns a fresh object per withCategory() call, so the spies
        // are unreachable. Use a logger with a stable category object instead.
        const makeSpyLogger = () => {
            const category = {
                info: jest.fn(),
                warning: jest.fn(),
                success: jest.fn(),
                error: jest.fn(),
                debug: jest.fn(),
            };
            return {
                logger: invalid<FillLogger>({
                    withCategory: () => category,
                    challengeTag: (c: Challenge) => `[Challenge ${c.id}]`,
                }),
                category,
            };
        };
        const emptySearch = () =>
            jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
                opts && opts.search ? [] : [allowedPhoto('full', ['Misc'])],
            );

        test('terms from the challenge title → warning naming the searched terms', async () => {
            // Reaching the fallback means the term was searched AND no library
            // tag could be resolved for it, so the off-theme submission that
            // follows is worth a warning rather than a debug line.
            const { logger, category } = makeSpyLogger();
            await fetchCandidatesForChallenge(
                invalid({ id: 'c1', title: 'Pink In Nature' }),
                'tok',
                {}, // no user tags — terms derive from the title
                { getEligiblePhotos: emptySearch(), logger },
            );
            expect(category.warning).toHaveBeenCalledWith(
                expect.stringContaining('tag search found nothing conclusive for [Challenge c1]'),
                null,
            );
            expect(category.warning).toHaveBeenCalledWith(expect.stringContaining('Review the selected photo'), null);
        });

        test("terms from the user's Must Include Tags → warning (their config matches nothing)", async () => {
            const { logger, category } = makeSpyLogger();
            await fetchCandidatesForChallenge(
                invalid({ id: 'c1', title: 'Pink In Nature' }),
                'tok',
                { mustIncludeTags: ['sunset'] },
                { getEligiblePhotos: emptySearch(), logger },
            );
            expect(category.warning).toHaveBeenCalledWith(
                expect.stringContaining('Must/Should Include Tags returned no eligible photo.'),
                null,
            );
        });
    });

    test('falls back when search returns only non-allowed photos', async () => {
        const blockedItem = { id: 'b', labels: ['Cat'], permission: { allowed: false } };
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts && opts.search ? [blockedItem] : [allowedPhoto('full', ['Misc'])],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1' }),
            'tok',
            { mustIncludeTags: ['cat'] },
            { getEligiblePhotos, logger: makeLogger() },
        );
        // The walk leads; the themed hit trails (the merge, don't discard rule).
        // It is not allowed, so the picker drops it before any scoring.
        expect(out.map((p) => p.id)).toEqual(['full', 'b']);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' });
    });

    test.each([
        { title: undefined, unfilteredOnly: false },
        { title: 'Cats', unfilteredOnly: true },
    ])(
        'goes straight to the unfiltered fetch for $title with unfilteredOnly=$unfilteredOnly',
        async ({ title, unfilteredOnly }) => {
            const getEligiblePhotos = jest.fn(async () => [allowedPhoto('x')]);
            const out = await fetchCandidatesForChallenge(
                invalid({ id: 'c1', title }),
                'tok',
                {},
                { getEligiblePhotos, logger: makeLogger(), unfilteredOnly },
            );
            expect(out.map((p) => p.id)).toEqual(['x']);
            expect(getEligiblePhotos).toHaveBeenCalledTimes(1);
            expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' });
        },
    );

    test('tolerates a single search term throwing (other terms still contribute)', async () => {
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) => {
            if (opts && opts.search === 'cat') throw new Error('boom');
            if (opts && opts.search === 'dog') return [allowedPhoto('p2', ['Dog'])];
            return [allowedPhoto('full')];
        });
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1' }),
            'tok',
            { mustIncludeTags: ['cat', 'dog'] },
            { getEligiblePhotos, logger: makeLogger() },
        );
        expect(out.map((p) => p.id)).toEqual(['p2']);
        expect(getEligiblePhotos).not.toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' }); // dog matched → no fallback
    });
});

describe('semantic matching wiring (always on)', () => {
    test('always computes semantic scores and threads them into the pick', async () => {
        // p1 wins the lexical tiebreak (newer upload); the semantic map flips
        // the choice to the on-theme p2. No setting required — always on.
        const photos = [allowedPhoto('p1', ['Random'], 9000), allowedPhoto('p2', ['Random'], 8000)];
        const getSemanticScores = jest.fn().mockResolvedValue(
            new Map([
                ['p1', 0.1],
                ['p2', 0.9],
            ]),
        );
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const res = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue(photos),
            submitToChallenge,
            getSemanticScores,
        });
        expect(res).toBe('submitted');
        expect(getSemanticScores).toHaveBeenCalledTimes(1);
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p2'], 'tok');
    });

    test('scorer returning null leaves ranking lexical', async () => {
        const photos = [allowedPhoto('p1', ['Random'], 9000), allowedPhoto('p2', ['Random'], 8000)];
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue(photos),
            submitToChallenge,
            getSemanticScores: jest.fn().mockResolvedValue(null),
        });
        // Newer upload wins the lexical tiebreak when there's no semantic signal.
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
    });

    test('scorer throwing degrades gracefully — fill still proceeds', async () => {
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const challenge = makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const res = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge,
            getSemanticScores: jest.fn().mockRejectedValue(new Error('boom')),
        });
        expect(res).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['p1'], 'tok');
    });
});

describe('describeSubmitFailure — surfacing the server rejection reason', () => {
    test('strips HTML from the GuruShots per-image message', () => {
        const raw = {
            success: false,
            message: "This image <b>has won a challenge</b><br/><span>it can't participate in another</span>",
        };
        expect(describeSubmitFailure(raw)).toBe("This image has won a challenge it can't participate in another");
    });

    test('reads error / errors[] shapes', () => {
        expect(describeSubmitFailure({ error: 'Photo already entered' })).toBe('Photo already entered');
        expect(describeSubmitFailure({ errors: ['Limit reached'] })).toBe('Limit reached');
    });

    test('null / non-object → safe placeholder, never throws', () => {
        expect(describeSubmitFailure(null)).toBe('no response body');
        expect(describeSubmitFailure(undefined)).toBe('no response body');
        expect(describeSubmitFailure('nope')).toBe('no response body');
    });

    test('unknown shape → truncated JSON dump rather than an empty reason', () => {
        const out = describeSubmitFailure({ success: false, code: 7, detail: { a: 1 } });
        expect(out.length).toBeGreaterThan(0);
        expect(out).toContain('success');
    });

    test('a message that is a long run of opening brackets is read in linear time', () => {
        const started = Date.now();
        expect(describeSubmitFailure({ message: `${'<'.repeat(100_000)} nope` }).length).toBeLessThanOrEqual(4096);
        expect(describeSubmitFailure({ errors: ['<'.repeat(100_000)] })).toMatch(/^<+$/);
        expect(Date.now() - started).toBeLessThan(1000);
    });
});

describe('fillChallengeNow surfaces the rejection reason to the caller', () => {
    test('ok=false with a server message → error carries the reason', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 86400 });
        const result = await fillChallengeNow(challenge, 'tok', 'one', {
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn().mockResolvedValue({
                ok: false,
                raw: { success: false, message: 'This image <b>has won a challenge</b>' },
            }),
        });
        expect(result.success).toBe(false);
        expect(result.error).toContain('has won a challenge');
    });
});

describe('letter challenges ("Begins With L") — tag-based fill, end to end', () => {
    test('fetchCandidatesForChallenge skips the search and fetches the full library (with a debug breadcrumb)', async () => {
        const debug = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning: jest.fn(), success: jest.fn(), error: jest.fn(), debug }),
            challengeTag: () => '[Challenge c1: Begins With L]',
        });
        const getEligiblePhotos = jest.fn(async () => [
            allowedPhoto('best', ['Pink'], 9000),
            allowedPhoto('landscape', ['Landscape'], 1000),
        ]);
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1', title: 'Begins With L' }),
            'tok',
            {},
            { getEligiblePhotos, logger },
        );
        expect(out.map((p) => p.id)).toEqual(['best', 'landscape']);
        expect(getEligiblePhotos).toHaveBeenCalledTimes(1);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' }); // no { search } term
        expect(debug).toHaveBeenCalledWith(expect.stringContaining('letter challenge "L"'), null);
    });

    test('staggered fill submits the L-tagged photo, not the newer off-theme best performer', async () => {
        // 1 slot, interval 10m, T-9m → due to submit (mirrors the spacing tests).
        const challenge = makeChallenge({
            title: 'Begins With L',
            url: '',
            maxSubmits: 2,
            entries: [{ id: 'e1' }],
            closeIn: 9 * 60,
        });
        const getEligiblePhotos = jest.fn().mockResolvedValue([
            allowedPhoto('best', ['Pink'], 9000), // newer, would win best-performer — but no L label
            allowedPhoto('landscape', ['Landscape'], 1000), // the only L-tagged photo
        ]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(getEligiblePhotos).toHaveBeenCalledTimes(1);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' }); // no themed search
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['landscape'], 'tok');
    });

    test('emergency fill near the deadline also honors the letter filter', async () => {
        // autoSubmit off → emergency owns the slot; within the 300s window.
        const challenge = makeChallenge({
            title: 'Begins With L',
            url: '',
            maxSubmits: 2,
            entries: [{ id: 'e1' }],
            closeIn: 100,
        });
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([allowedPhoto('best', ['Pink'], 9000), allowedPhoto('lion', ['Lion'], 1000)]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(getEligiblePhotos).toHaveBeenCalledTimes(1);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' }); // no themed search
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['lion'], 'tok');
    });

    test('letter challenge WITH must tags uses the themed search and suppresses the breadcrumb', async () => {
        // When a user sets Must Include Tags, buildSearchTerms returns those tags
        // (the letter guard never fires), so the candidate fetch is the themed
        // search — not the full-library path — and the breadcrumb stays quiet. The
        // client-side letter filter still applies later in pickPhotosForChallenge.
        const debug = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning: jest.fn(), success: jest.fn(), error: jest.fn(), debug }),
            challengeTag: () => '[Challenge c1: Begins With L]',
        });
        const getEligiblePhotos = jest.fn(async (_id: string | number, _tok: string, opts: EligibleOptions) =>
            opts && opts.search === 'leaf' ? [allowedPhoto('leaf', ['Leaf'], 1000)] : [],
        );
        const out = await fetchCandidatesForChallenge(
            invalid({ id: 'c1', title: 'Begins With L' }),
            'tok',
            { mustIncludeTags: ['leaf'] },
            { getEligiblePhotos, logger },
        );
        expect(out.map((p) => p.id)).toEqual(['leaf']);
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', {
            search: 'leaf',
            paginate: true,
            budgetMs: expect.any(Number),
            logLabel: 'autoSubmit',
        });
        expect(debug).not.toHaveBeenCalled();
    });

    test('"C is for…" staggered fill submits the C-tagged photo, not the newer off-theme best performer', async () => {
        const challenge = makeChallenge({
            title: 'C is for…',
            url: '',
            maxSubmits: 2,
            entries: [{ id: 'e1' }],
            closeIn: 9 * 60,
        });
        const getEligiblePhotos = jest.fn().mockResolvedValue([
            allowedPhoto('best', ['Pink'], 9000), // newer, would win best-performer — but no C label
            allowedPhoto('castle', ['Castle'], 1000), // the only C-tagged photo
        ]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(getEligiblePhotos).toHaveBeenCalledWith('c1', 'tok', { paginate: true, logLabel: 'autoSubmit' }); // no themed search
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['castle'], 'tok');
    });

    test('no letter match → off-theme fallback still submits but logs a WARNING (survives packaged builds)', async () => {
        const warning = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning, success: jest.fn(), error: jest.fn(), debug: jest.fn() }),
            challengeTag: () => '[Challenge c1: C is for…]',
        });
        const challenge = makeChallenge({
            title: 'C is for…',
            url: '',
            maxSubmits: 2,
            entries: [{ id: 'e1' }],
            closeIn: 9 * 60,
        });
        // Library has no C-labelled photo at all → the picker relaxes to the
        // unfiltered set (submitWithoutTagMatch defaults true) and must say so
        // at a level a packaged-build user can actually see.
        const getEligiblePhotos = jest.fn().mockResolvedValue([allowedPhoto('dog', ['Dog'], 9000)]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['dog'], 'tok');
        expect(warning).toHaveBeenCalledWith(
            expect.stringContaining('no eligible photo has a label starting with "C"'),
            null,
        );
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('off-theme photo may be submitted'), null);
    });

    test('the emergency-fill dry-run probe never emits the fallback warning', async () => {
        const warning = jest.fn();
        const logger = invalid<FillLogger>({
            withCategory: () => ({ info: jest.fn(), warning, success: jest.fn(), error: jest.fn(), debug: jest.fn() }),
            challengeTag: () => '[Challenge c1: C is for…]',
        });
        // autoSubmit on + no C-labelled photo: the probe's pick relaxes internally
        // and returns a photo, so emergency fill stands down ('skipped'). A probe
        // never submits, so it must never warn about an off-theme submission.
        // On-schedule (the second row lands at T-60s, after this instant), so the
        // probe — not a behind-schedule batch — decides.
        const challenge = makeChallenge({
            title: 'C is for…',
            url: '',
            maxSubmits: 2,
            entries: [{ id: 'e1' }],
            closeIn: 100,
        });
        const getEligiblePhotos = jest.fn().mockResolvedValue([allowedPhoto('dog', ['Dog'], 9000)]);
        const submitToChallenge = jest.fn();
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                emergencySubmit: 300,
                schedule: [
                    { count: 1, seconds: 1800 },
                    { count: 2, seconds: 60 },
                ],
            }),
            logger,
            getEligiblePhotos,
            submitToChallenge,
        });
        expect(result).toBe('skipped');
        expect(submitToChallenge).not.toHaveBeenCalled();
        expect(warning).not.toHaveBeenCalled();
    });
});

describe('resolveScheduleTarget — target entry count for the time remaining', () => {
    test('picks the largest row whose threshold has been reached', () => {
        // T-25m: only the 30m row applies.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 25 * 60, 4)).toBe(2);
        // T-19m: 30m and 20m rows apply → 3.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 19 * 60, 4)).toBe(3);
        // T-5m: every row applies → 4.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 5 * 60, 4)).toBe(4);
    });

    test('no row reached yet → 0', () => {
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 31 * 60, 4)).toBe(0);
    });

    test('threshold boundary is inclusive (secondsRemaining === row.seconds)', () => {
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 1800, 4)).toBe(2);
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 1801, 4)).toBe(0);
    });

    test('schedule end-aligns to max_photo_submits (final row → final slot)', () => {
        // max 3: shift 1 → rows become {2 @ 1200s, 3 @ 600s}; at T-5m both apply.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 300, 3)).toBe(3);
        // max 2: shift 2 → single row {2 @ 600s}; at T-5m it applies.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 300, 2)).toBe(2);
    });

    test('2-image challenge does not fill at the Image-2 time', () => {
        // T-25m: the (clamped) Image-2 row @ 30m does not apply. End-aligned,
        // the 2nd photo follows the Image-4 row @ 10m instead.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 1500, 2)).toBe(0);
        // Inside the remapped 10m window the fill becomes due.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 500, 2)).toBe(2);
    });

    test('3-image challenge shifts by one (images 2/3 use the Image-3/4 times)', () => {
        // T-~18m: only the remapped Image-3 row (1200s → count 2) applies.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 1100, 3)).toBe(2);
        // T-~8m: the remapped Image-4 row (600s → count 3) applies too.
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 500, 3)).toBe(3);
        // Above the shifted span nothing is due yet (the Image-2 row @ 30m does not apply).
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, 1500, 3)).toBe(0);
    });

    test('undefined / NaN max_photo_submits → finite result, never NaN', () => {
        const forUndefined = resolveScheduleTarget(DEFAULT_SCHEDULE, 300, undefined);
        const forNaN = resolveScheduleTarget(DEFAULT_SCHEDULE, 300, NaN);
        expect(forUndefined).toBe(0);
        expect(forNaN).toBe(0);
        expect(Number.isFinite(forUndefined)).toBe(true);
        expect(Number.isFinite(forNaN)).toBe(true);
    });

    test('non-finite secondsRemaining → 0', () => {
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, NaN, 4)).toBe(0);
        expect(resolveScheduleTarget(DEFAULT_SCHEDULE, Infinity, 4)).toBe(0);
    });

    test('an empty schedule → 0', () => {
        expect(resolveScheduleTarget([], 300, 4)).toBe(0);
    });

    test('row order is irrelevant', () => {
        const shuffled = [DEFAULT_SCHEDULE[2], DEFAULT_SCHEDULE[0], DEFAULT_SCHEDULE[1]];
        expect(resolveScheduleTarget(shuffled, 19 * 60, 4)).toBe(3);
        expect(resolveScheduleTarget(shuffled, 5 * 60, 4)).toBe(4);
    });
});

describe('getNextScheduleThresholdSec — when the next fill becomes due', () => {
    test('returns the largest threshold among rows above the current entry count', () => {
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, 0, 4)).toBe(1800);
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, 2, 4)).toBe(1200);
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, 3, 4)).toBe(600);
    });

    test('returns 0 when every row is satisfied', () => {
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, 4, 4)).toBe(0);
    });

    test('returns 0 when the end-aligned schedule is already satisfied', () => {
        // max 2: the schedule end-aligns to a single row {2 @ 600s}, which is
        // not above entryCount 2 — nothing further is ever due.
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, 2, 2)).toBe(0);
    });

    test('2-image challenge: next fill due at the Image-4 time, not the Image-2 time', () => {
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, 1, 2)).toBe(600);
    });

    test('off rows shift positionally but do not extend the active span', () => {
        // Image 4 is off → active span is 3 → shift 1 for max 2: the 2nd photo
        // follows the Image-3 time.
        const withOffTail = [
            { count: 2, seconds: 1800 },
            { count: 3, seconds: 1200 },
            { count: 4, seconds: 0 },
        ];
        expect(getNextScheduleThresholdSec(withOffTail, 1, 2)).toBe(1200);
        // A single-row schedule spans only image 2 → no shift for max 2: no
        // behavior change for users who configured just "Image 2".
        expect(getNextScheduleThresholdSec([{ count: 2, seconds: 1800 }], 1, 2)).toBe(1800);
    });

    test('sparse schedule shifts positionally (gap rows fall off the front)', () => {
        // Rows {2, 4} with max 3: shift 1 maps Image-4 → image 3 and drops the
        // Image-2 row (its position lands on count 1, which always exists).
        const sparse = [
            { count: 2, seconds: 1800 },
            { count: 4, seconds: 600 },
        ];
        expect(getNextScheduleThresholdSec(sparse, 1, 3)).toBe(600);
        expect(resolveScheduleTarget(sparse, 500, 3)).toBe(3);
    });

    test('unordered rows: still picks the largest applicable threshold', () => {
        const unordered = [
            { count: 4, seconds: 600 },
            { count: 2, seconds: 1800 },
            { count: 3, seconds: 1200 },
        ];
        expect(getNextScheduleThresholdSec(unordered, 1, 4)).toBe(1800);
    });

    test('an empty schedule → 0', () => {
        expect(getNextScheduleThresholdSec([], 0, 4)).toBe(0);
    });

    test('non-finite entryCount / max are coerced to 0, result stays finite', () => {
        // entryCount NaN → treated as 0 → first row applies.
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, NaN, 4)).toBe(1800);
        // max undefined → 0 → every row clamps to 0 → nothing is ever due.
        expect(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, 0, undefined)).toBe(0);
        expect(Number.isFinite(getNextScheduleThresholdSec(DEFAULT_SCHEDULE, NaN, NaN))).toBe(true);
    });
});

describe('pre-submit live re-check (refreshChallengeState) — stale pass snapshot', () => {
    // The pass-start snapshot can be minutes old by the time a fill fires; an
    // entry added outside the pass (e.g. a manual submission) must stand the
    // fill down instead of over-submitting. These tests drive the re-check
    // through the three autorun submit paths plus the helper directly.

    // Logger whose lines are capturable (makeLogger returns fresh jest.fn()s
    // per withCategory call, so message assertions are impossible with it).
    const makeCapturingLogger = () => {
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

    // Full member shape: the adoption guard requires entries (array), boost
    // (object), and ranking.exposure — the fields unguarded downstream
    // consumers (runBoost, evaluateVotingDecision) read off the challenge.
    const freshList = (id: string, entries: unknown[]) => ({
        challenges: [
            {
                id,
                member: {
                    boost: { state: 'LOCKED', timeout: 0 },
                    ranking: { entries, exposure: { exposure_factor: 100 } },
                },
            },
        ],
    });

    // A due fill: 1 entry at T-9m with a single {2 @ T-10m} row → target 2.
    const dueChallenge = () => makeChallenge({ maxSubmits: 2, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
    const dueDeps = (over = {}) => ({
        settings: makeSettings({ autoSubmit: true, schedule: [{ count: 2, seconds: 600 }] }),
        logger: makeLogger(),
        getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
        submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        ...over,
    });

    test('manual mid-pass submission satisfies the target → stands down, logs why, never submits', async () => {
        const challenge = dueChallenge();
        const { logger, lines } = makeCapturingLogger();
        const deps = dueDeps({
            logger,
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 4,
                        close_time: NOW + 9 * 60,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: {
                                entries: [{ id: 'e1' }, { id: 'manual1' }],
                                exposure: { exposure_factor: 100 },
                            },
                        },
                    },
                ],
            }),
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
        expect(lines.info.some((m) => m.includes('standing down') && m.includes('2 entries (target 2)'))).toBe(true);
    });

    test('fresh state shows slots full → stands down without submitting', async () => {
        const challenge = dueChallenge();
        const deps = dueDeps({
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('c1', [{ id: 'm1' }, { id: 'm2' }])),
        });
        // e1 is kept by the union merge → 3 entries on a 2-slot challenge.
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('refresh rejects → submit proceeds on pass-start data (stale-over-skip policy)', async () => {
        const challenge = dueChallenge();
        const deps = dueDeps({ getActiveChallenges: jest.fn().mockRejectedValue(new Error('boom')) });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('submitted');
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
    });

    test('refresh resolves { challenges: [] } (the real transport-failure shape) → submit proceeds', async () => {
        // makePostRequest never rejects: a network blip surfaces as an empty
        // list. It must be treated as unavailable, never as "challenge gone".
        const challenge = dueChallenge();
        const { logger, lines } = makeCapturingLogger();
        const deps = dueDeps({
            logger,
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [] }),
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('submitted');
        expect(deps.submitToChallenge).toHaveBeenCalledTimes(1);
        expect(lines.warning.some((m) => m.includes('could not refresh live challenge state'))).toBe(true);
    });

    test.each([
        ['empty object', {}],
        ['challenges undefined', { challenges: undefined }],
        ['entries not an array', { challenges: [{ id: 'c1', member: { ranking: { entries: null } } }] }],
        ['member missing', { challenges: [{ id: 'c1' }] }],
        ['member not an object', { challenges: [{ id: 'c1', member: 'oops' }] }],
        // Entries valid but a field an unguarded downstream consumer needs is
        // absent — adopting these would crash the pass later in the cycle.
        [
            'boost missing',
            { challenges: [{ id: 'c1', member: { ranking: { entries: [], exposure: { exposure_factor: 1 } } } }] },
        ],
        [
            'ranking.exposure missing',
            { challenges: [{ id: 'c1', member: { boost: { state: 'LOCKED' }, ranking: { entries: [] } } }] },
        ],
    ])('malformed refresh payload (%s) → submit proceeds, no adoption, no throw', async (_label, payload) => {
        const challenge = dueChallenge();
        const originalMember = challenge.member;
        const deps = dueDeps({ getActiveChallenges: jest.fn().mockResolvedValue(payload) });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('submitted');
        expect(challenge.member).toBe(originalMember);
    });

    test('challenge absent from a non-empty fresh list → gone → skipped', async () => {
        const challenge = dueChallenge();
        const deps = dueDeps({
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('other-challenge', [])),
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('challenge absent from a PRUNE-UNSAFE fresh list → invalid (it may be the dropped element) → skipped', async () => {
        const challenge = dueChallenge();
        const deps = dueDeps({
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [{ id: 'other-challenge' }],
                pruneUnsafe: true,
            }),
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('refreshChallengeState: absent on a prune-unsafe read → invalid, not gone', async () => {
        const challenge = dueChallenge();
        const deps = {
            getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [{ id: 'other' }], pruneUnsafe: true }),
            logger: makeLogger(),
        };
        expect(await refreshChallengeState(challenge, 'tok', deps, 'autoSubmit')).toBe('invalid');
    });

    test('refreshChallengeState: the challenge present on a prune-unsafe read still refreshes', async () => {
        // The flag alone does not invalidate the read — only an absence it could have caused does.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }] });
        const response = { ...freshList('c1', [{ id: 'e1' }]), pruneUnsafe: true };
        const deps = { getActiveChallenges: jest.fn().mockResolvedValue(response), logger: makeLogger() };
        expect(await refreshChallengeState(challenge, 'tok', deps, 'autoSubmit')).toBe('refreshed');
        expect(challenge.member!.ranking!.entries!.map((e) => e.id)).toEqual(['e1']);
    });

    test('success log "(N slots remain)" reflects the refreshed count, not the stale one', async () => {
        // 4-slot challenge, target 4 at T-9m, 1 stale entry (3 slots free).
        // Fresh state shows a manual entry → 2 entries, 2 slots free; after
        // this submit 1 remains — the log must say 1, not the stale 2.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }], closeIn: 9 * 60 });
        const { logger, lines } = makeCapturingLogger();
        const deps = dueDeps({
            settings: makeSettings({ autoSubmit: true, schedule: [{ count: 4, seconds: 600 }] }),
            logger,
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [
                    {
                        id: 'c1',
                        max_photo_submits: 4,
                        close_time: NOW + 9 * 60,
                        member: {
                            boost: { state: 'LOCKED', timeout: 0 },
                            ranking: {
                                entries: [{ id: 'e1' }, { id: 'manual1' }],
                                exposure: { exposure_factor: 100 },
                            },
                        },
                    },
                ],
            }),
        });
        const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('submitted');
        expect(lines.success.some((m) => m.includes('(1 slots remain'))).toBe(true);
    });

    test('union merge keeps a locally reflected entry the server has not caught up on', async () => {
        // Same-cycle read-after-write race: boost fill-new submitted seconds
        // ago (reflectNewEntry), the refresh payload lags behind — the local
        // entry must survive the merge or the same slot gets submitted twice.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }] });
        reflectNewEntry(challenge, 'local-fill');
        const response = freshList('c1', [{ id: 'e1' }, { id: 'server2' }]);
        const result = await refreshChallengeState(
            challenge,
            'tok',
            { getActiveChallenges: jest.fn().mockResolvedValue(response), logger: makeLogger() },
            'autoSubmit',
        );
        expect(result).toBe('refreshed');
        // In-place adoption: later actions this cycle see the fresh member.
        expect(challenge.member).toBe(response.challenges[0].member);
        expect(challenge.member!.ranking!.entries!.map((e) => e.id)).toEqual(['e1', 'server2', 'local-fill']);
    });

    test('locally-raised boost/turbo flags survive the refresh', async () => {
        // The refresh swaps `challenge.member` for the fresh payload wholesale. An entry that
        // is also in the fresh list therefore comes back with the SERVER's flags — and the
        // server has not registered an apply from seconds ago, so it reports turbo/boosted
        // false. Taken as-is, that would undo reflectEntryFlag: under the default action order
        // (turbo, then autoSubmit, then boost) a turbo applied earlier in the pass would have its
        // flag wiped here, and boost would then pick the very entry turbo had just consumed.
        const challenge = invalid<Challenge>({
            id: 'c1',
            max_photo_submits: 4,
            close_time: NOW + 600,
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: {
                    entries: [
                        { id: 'e1', turbo: true, boosted: false },
                        { id: 'e2', turbo: false, boosted: true },
                        { id: 'e3' },
                    ],
                    exposure: { exposure_factor: 100 },
                },
            },
        });
        const deps = {
            // The server still reports every entry as untouched.
            getActiveChallenges: jest.fn().mockResolvedValue(
                freshList('c1', [
                    { id: 'e1', turbo: false, boosted: false },
                    { id: 'e2', turbo: false, boosted: false },
                    { id: 'e3', turbo: false, boosted: false },
                ]),
            ),
            logger: makeLogger(),
        };

        const result = await refreshChallengeState(challenge, 'tok', deps, 'autoSubmit');

        expect(result).toBe('refreshed');
        const byId = Object.fromEntries(challenge.member!.ranking!.entries!.map((e) => [e.id, e]));
        expect(byId.e1.turbo).toBe(true);
        expect(byId.e2.boosted).toBe(true);
        // Flags are only ever raised, never cleared — an untouched entry stays untouched.
        expect(byId.e3.turbo).toBe(false);
        expect(byId.e3.boosted).toBe(false);
    });

    test('a server-reported flag is kept even when the local snapshot lacked it', async () => {
        const challenge = invalid<Challenge>({
            id: 'c1',
            max_photo_submits: 4,
            close_time: NOW + 600,
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: { entries: [{ id: 'e1' }], exposure: { exposure_factor: 100 } },
            },
        });
        const deps = {
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('c1', [{ id: 'e1', boosted: true }])),
            logger: makeLogger(),
        };

        await refreshChallengeState(challenge, 'tok', deps, 'autoSubmit');

        expect(challenge.member!.ranking!.entries![0].boosted).toBe(true);
    });

    test('helper without the dep wired → unavailable', async () => {
        const challenge = makeChallenge();
        const result = await refreshChallengeState(challenge, 'tok', { logger: makeLogger() }, 'autoSubmit');
        expect(result).toBe('unavailable');
    });

    test('mock-mode aliasing: fresh IS the same cached object → refreshed, entries untouched', async () => {
        // Mock getActiveChallenges returns the identical session-cached
        // objects, so prev and fresh entries are the SAME array. The merge
        // must not drop, duplicate, or endlessly grow it.
        const challenge = invalid<Challenge>({
            id: 'c1',
            max_photo_submits: 4,
            close_time: NOW + 600,
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: { entries: [{ id: 'e1' }, { id: 'e2' }], exposure: { exposure_factor: 100 } },
            },
        });
        const result = await refreshChallengeState(
            challenge,
            'tok',
            { getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }), logger: makeLogger() },
            'autoSubmit',
        );
        expect(result).toBe('refreshed');
        expect(challenge.member!.ranking!.entries!.map((e) => e.id)).toEqual(['e1', 'e2']);
    });

    test('an id-less local entry survives the merge (kept once, never dropped or duplicated)', async () => {
        const challenge = makeChallenge({ maxSubmits: 4, entries: [{ id: 'e1' }, { votes: 3 }] });
        const deps = {
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('c1', [{ id: 'e1' }])),
            logger: makeLogger(),
        };
        expect(await refreshChallengeState(challenge, 'tok', deps, 'autoSubmit')).toBe('refreshed');
        expect(challenge.member!.ranking!.entries).toHaveLength(2);
        // A second refresh in the same pass must not append another copy —
        // id-less entries are deduped by object identity, not by id.
        deps.getActiveChallenges.mockResolvedValue(freshList('c1', [{ id: 'e1' }]));
        expect(await refreshChallengeState(challenge, 'tok', deps, 'autoSubmit')).toBe('refreshed');
        expect(challenge.member!.ranking!.entries).toHaveLength(2);
    });

    test('mock-mode aliasing with an id-less entry → no self-duplication', async () => {
        // prev and fresh are the SAME array here; the id-less entry is already
        // present in freshEntries, so identity-dedupe must not re-append it.
        const idless = { votes: 3 };
        const challenge = invalid<Challenge>({
            id: 'c1',
            max_photo_submits: 4,
            close_time: NOW + 600,
            member: {
                boost: { state: 'LOCKED', timeout: 0 },
                ranking: { entries: [{ id: 'e1' }, idless], exposure: { exposure_factor: 100 } },
            },
        });
        const result = await refreshChallengeState(
            challenge,
            'tok',
            { getActiveChallenges: jest.fn().mockResolvedValue({ challenges: [challenge] }), logger: makeLogger() },
            'autoSubmit',
        );
        expect(result).toBe('refreshed');
        expect(challenge.member!.ranking!.entries).toHaveLength(2);
    });

    test('emergencySubmit: challenge gone from a non-empty fresh list → skipped, no submit', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [], closeIn: 200 });
        const deps = {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn(),
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('some-other-id', [])),
        };
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('emergencySubmit: a prune-unsafe re-read without the challenge → skipped, no submit', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [], closeIn: 200 });
        const deps = {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn(),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [{ id: 'some-other-id' }],
                pruneUnsafe: true,
            }),
        };
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('emergencySubmit: refresh rejects → batch proceeds on pass-start data', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [], closeIn: 200 });
        const deps = {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2')]),
            submitToChallenge: jest
                .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
                .mockResolvedValue({ ok: true, raw: { success: true } }),
            getActiveChallenges: jest.fn().mockRejectedValue(new Error('boom')),
        };
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('submitted');
        expect(deps.submitToChallenge.mock.calls[0][1]).toHaveLength(2);
    });

    test('emergencySubmit: refreshed entries shrink the batch → picked truncated to the free slots', async () => {
        // autoSubmit off → emergency fill owns the challenge inside the window.
        const challenge = makeChallenge({ maxSubmits: 4, entries: [], closeIn: 200 });
        const deps = {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2'), allowedPhoto('p3'), allowedPhoto('p4')]),
            submitToChallenge: jest
                .fn<ReturnType<SubmitToChallenge>, Parameters<SubmitToChallenge>>()
                .mockResolvedValue({ ok: true, raw: { success: true } }),
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('c1', [{ id: 'm1' }, { id: 'm2' }])),
        };
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('submitted');
        const submittedIds = deps.submitToChallenge.mock.calls[0][1];
        expect(submittedIds).toHaveLength(2);
    });

    test('emergencySubmit: refreshed state full → stands down without submitting', async () => {
        const challenge = makeChallenge({ maxSubmits: 2, entries: [], closeIn: 200 });
        const deps = {
            settings: makeSettings({ autoSubmit: false, emergencySubmit: 300 }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1'), allowedPhoto('p2')]),
            submitToChallenge: jest.fn(),
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('c1', [{ id: 'm1' }, { id: 'm2' }])),
        };
        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, deps);
        expect(result).toBe('skipped');
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('fillNew: refreshed state full → no-slots, callers fall back to an existing entry', async () => {
        const challenge = makeChallenge({ maxSubmits: 1, entries: [] });
        const deps = {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn(),
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('c1', [{ id: 'manual1' }])),
        };
        const result = await submitNewEntryForAction(challenge, 'tok', deps);
        expect(result).toEqual({ ok: false, imageId: null, reason: 'no-slots' });
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('fillNew: challenge gone from a non-empty fresh list → challenge-gone', async () => {
        const challenge = makeChallenge({ maxSubmits: 1, entries: [] });
        const deps = {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn(),
            getActiveChallenges: jest.fn().mockResolvedValue(freshList('some-other-id', [])),
        };
        const result = await submitNewEntryForAction(challenge, 'tok', deps);
        expect(result).toEqual({ ok: false, imageId: null, reason: 'challenge-gone' });
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });

    test('fillNew: a prune-unsafe re-read without the challenge → data-incomplete, no submit', async () => {
        const challenge = makeChallenge({ maxSubmits: 1, entries: [] });
        const deps = {
            settings: makeSettings(),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([allowedPhoto('p1')]),
            submitToChallenge: jest.fn(),
            getActiveChallenges: jest.fn().mockResolvedValue({
                challenges: [{ id: 'some-other-id' }],
                pruneUnsafe: true,
            }),
        };
        const result = await submitNewEntryForAction(challenge, 'tok', deps);
        expect(result).toEqual({ ok: false, imageId: null, reason: 'data-incomplete' });
        expect(deps.submitToChallenge).not.toHaveBeenCalled();
    });
});

describe('photo-stats enrichment in the fill pipeline', () => {
    const photoStats = require('../../src/ts/core/services/photoStats') as typeof photoStatsModule;

    // Stable per-category logger so warnings can be asserted on.
    const makeCapturingLogger = () => {
        const level = invalid<jest.MockedObject<CategoryLogger>>({
            info: jest.fn(),
            warning: jest.fn(),
            success: jest.fn(),
            error: jest.fn(),
            debug: jest.fn(),
        });
        return {
            withCategory: jest.fn(() => level),
            challengeTag: invalid<FillLogger['challengeTag']>((c?: Challenge) => `[Challenge ${c?.id}: ${c?.title}]`),
            __level: level,
        };
    };

    // Abstract title: nothing can match it, so the popularity tiers decide —
    // the "Your Legacy" case.
    const abstractChallenge = (over = {}) =>
        makeChallenge({ title: 'Your Legacy', url: 'your-legacy', entries: [{ id: 'e1' }], ...over });

    const libraryPhoto = (id: string, views: number, uploadDate: number) => ({
        id,
        labels: ['Boy', 'Soccer'],
        // The real get_photos_private shape: votes flat zero, no achievements.
        votes: 0,
        views,
        upload_date: uploadDate,
        permission: { allowed: true, message: null },
    });

    beforeEach(() => {
        statsStoreData = null;
        photoStats.__resetForTests();
        photoStats.resetPassState();
    });

    test('enriched vote counts decide the pick, beating the higher-view photo', async () => {
        // 'soccer' has more views and is newer, so it wins on the unenriched
        // data. 'portfolio' has 100k votes.
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('soccer', 1203, 9000), libraryPhoto('portfolio', 400, 1000)]);
        const getImageData = jest.fn(
            async (id: string | number): Promise<ImageRecord> =>
                id === 'portfolio'
                    ? { votes: 100000, views: 400, achievements: [{ n: 1 }, { n: 2 }] }
                    : { votes: 3701, views: 1203, achievements: [{ n: 1 }] },
        );
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        const result = await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['portfolio'], 'tok');
    });

    test('Most Memorable uses expired 100k+ votes ahead of a freshly measured mud photo', async () => {
        statsStoreData = JSON.stringify({
            version: 1,
            photos: {
                portfolio: {
                    votes: 373147,
                    views: 12000,
                    achievementCount: 10,
                    fetchedAt: Date.now() - photoStats.STATS_TTL_MS - 1000,
                    likes: 0,
                    guruPicks: 0,
                },
                mud: { votes: 29000, views: 12587, achievementCount: 7, fetchedAt: Date.now(), likes: 0, guruPicks: 0 },
            },
        });
        const candidates = [
            { ...libraryPhoto('mud', 12587, 9000), labels: ['mud', 'human'] },
            libraryPhoto('portfolio', 12000, 1000),
            ...Array.from({ length: photoStats.MAX_ENRICH_PER_FILL }, (_, i) => libraryPhoto(`new${i}`, 1, 1)),
        ];
        const getImageData = jest.fn().mockResolvedValue({ votes: 1000, views: 1, achievements: [] });
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true });

        const result = await maybeAutoFillChallenge(
            abstractChallenge({ title: 'Most Memorable', url: 'most-memorable' }),
            'tok',
            NOW,
            {
                settings: makeSettings({ autoSubmit: true }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue(candidates),
                getSemanticScores: jest.fn().mockResolvedValue(null),
                getImageData,
                submitToChallenge,
            },
        );

        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['portfolio'], 'tok');
        expect(getImageData).not.toHaveBeenCalledWith('portfolio', 'tok');
        expect(getImageData).toHaveBeenCalledTimes(photoStats.MAX_ENRICH_PER_FILL);
    });

    test('a clean theme match costs no enrichment requests', async () => {
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([allowedPhoto('pink', ['Pink', 'Flower']), allowedPhoto('other', ['Car'], 1000)]);
        const getImageData = jest.fn();
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        const result = await maybeAutoFillChallenge(
            makeChallenge({ entries: [{ id: 'e1' }] }), // "Pink In Nature"
            'tok',
            NOW,
            {
                settings: makeSettings({ autoSubmit: true }),
                logger: makeLogger(),
                getEligiblePhotos,
                getImageData,
                submitToChallenge,
            },
        );

        expect(result).toBe('submitted');
        expect(getImageData).not.toHaveBeenCalled();
    });

    test('explains a popularity-decided pick at warning level, with the remedy', async () => {
        const logger = makeCapturingLogger();
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('soccer', 1203, 9000), libraryPhoto('portfolio', 400, 1000)]);
        const getImageData = jest.fn(async () => ({ votes: 500, views: 10, achievements: [] }));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        // An off-theme submission is surprising enough to warrant a warning —
        // the level is about severity, not reach. (Only `debug`/`api` are gated
        // on isSourceCode() in logger.ts; `info` reaches packaged builds too.)
        const warnings = logger.__level.warning.mock.calls.map(([msg]) => msg);
        const explanation = warnings.find((m) => m.includes('chosen on past performance'));
        expect(explanation).toBeDefined();
        expect(explanation).toContain('votes');
        expect(explanation).toContain('Per-Title Tag Rule');
        // Both photos were measured, so the line must NOT claim partial
        // coverage. enrichCandidates returns COPIES, so counting statsKnown on
        // the objects selectEnrichmentSet handed out reports 0 every time —
        // coverage has to be read off the patched scored entries.
        expect(explanation).toContain('of 2 equally off-theme candidates');
        expect(explanation).not.toContain('looked up for 0 of');
    });

    test('does NOT claim the theme was missed when every candidate matched it equally', async () => {
        const logger = makeCapturingLogger();
        // Both carry the challenge's own subject word, so they tie on the THEME
        // tiers at a non-zero score and popularity breaks the tie. This is the
        // routine shape of a resolved-tag fill (one tag searched server-side, so
        // every candidate carries it) — not a failure to match.
        const onThemePhoto = (id: string, views: number) => ({
            id,
            labels: ['Pink'],
            votes: 0,
            views,
            upload_date: 9000,
            permission: { allowed: true, message: null },
        });
        const getEligiblePhotos = jest.fn().mockResolvedValue([onThemePhoto('a', 900), onThemePhoto('b', 800)]);
        const getImageData = jest.fn(async (id) => ({
            votes: id === 'a' ? 10 : 900,
            views: 50,
            achievements: [],
        }));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        await maybeAutoFillChallenge(makeChallenge({ entries: [{ id: 'e1' }] }), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        // Warning "nothing matched the theme" here and telling the user
        // to add a Per-Title Tag Rule would be advice to repair a fill that
        // worked. That claim must not appear at any level.
        const allMessages = [
            ...logger.__level.warning.mock.calls,
            ...logger.__level.info.mock.calls,
            ...logger.__level.success.mock.calls,
        ].map(([msg]) => msg);
        expect(allMessages.some((m) => m.includes('matched the theme, so'))).toBe(false);
        expect(allMessages.some((m) => m.includes('equally off-theme'))).toBe(false);
        expect(allMessages.some((m) => m.includes('Per-Title Tag Rule'))).toBe(false);

        // It still explains WHICH photo won and why — just honestly, and at info
        // rather than crying wolf at warning level.
        const explanation = logger.__level.info.mock.calls
            .map(([msg]) => msg)
            .find((m) => m.includes('chosen on past performance'));
        expect(explanation).toBeDefined();
        expect(explanation).toContain('matched');
        expect(explanation).toContain('theme equally well');
        // 'b' has the higher real vote count, so it is the one that was submitted.
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['b'], 'tok');
        expect(explanation).toContain('b (900 votes');
    });

    test('treats a SEMANTIC-only match as on theme, with the lexical tier at zero', async () => {
        const logger = makeCapturingLogger();
        // The commit's motivating repro, and the case the previous test cannot
        // reach: "Stairs" stems to "stair", the label is "Staircase", and the
        // prefix matcher rejects that pair (delta 4 > MAX_STEM_PREFIX_DELTA), so
        // the LEXICAL tier scores 0. Only the lexicon says these are on theme.
        // Without this case, deleting the `semantic` clause from the theme-match
        // predicate would still pass the whole suite.
        const stairPhoto = (id: string, views: number) => ({
            id,
            labels: ['Staircase'],
            votes: 0,
            views,
            upload_date: 9000,
            permission: { allowed: true, message: null },
        });
        const photos = [stairPhoto('s1', 900), stairPhoto('s2', 800)];
        // Guard the premise: if the matcher ever learns "staircase" ~ "stair",
        // this test stops testing the semantic-only path and must be revisited.
        const { scorePhoto, buildChallengeKeywords } =
            require('../../src/ts/core/services/photoPicker') as typeof photoPickerModule;
        const challenge = makeChallenge({ title: 'Stairs', url: 'stairs', entries: [{ id: 'e1' }] });
        expect(scorePhoto(photos[0], buildChallengeKeywords(challenge))).toBe(0);

        const getSemanticScores = jest.fn().mockResolvedValue(
            new Map([
                ['s1', { score: 0.94, support: 1 }],
                ['s2', { score: 0.94, support: 1 }],
            ]),
        );
        const getImageData = jest.fn(async (id) => ({
            votes: id === 's2' ? 900 : 10,
            views: 50,
            achievements: [],
        }));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        await maybeAutoFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue(photos),
            getImageData,
            getSemanticScores,
            submitToChallenge,
        });

        const allMessages = [
            ...logger.__level.warning.mock.calls,
            ...logger.__level.info.mock.calls,
            ...logger.__level.success.mock.calls,
        ].map(([msg]) => msg);
        expect(allMessages.some((m) => m.includes('matched the theme, so'))).toBe(false);
        expect(allMessages.some((m) => m.includes('Per-Title Tag Rule'))).toBe(false);
        const explanation = logger.__level.info.mock.calls
            .map(([msg]) => msg)
            .find((m) => m.includes('chosen on past performance'));
        expect(explanation).toBeDefined();
        expect(explanation).toContain('theme equally well');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['s2'], 'tok');
    });

    test('reports partial coverage honestly when only some photos were measured', async () => {
        const logger = makeCapturingLogger();
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('a', 900, 9000), libraryPhoto('b', 800, 8000)]);
        // Only 'a' resolves; 'b' stays unmeasured.
        const getImageData = jest.fn(async (id) => (id === 'a' ? { votes: 5, views: 9, achievements: [] } : null));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        const explanation = logger.__level.warning.mock.calls
            .map(([msg]) => msg)
            .find((m) => m.includes('chosen on past performance'));
        expect(explanation).toContain('looked up for 1 of 2');
        // The unmeasured photo must never be reported as "0 votes" — that is
        // the flat-zero misreading this whole feature exists to remove.
        if (explanation!.includes(' b (')) {
            expect(explanation).toContain('not looked up yet');
        }
    });

    test('the explanation is withheld when the submit never lands', async () => {
        // Logging before the submit would tell the user an entry was chosen for
        // a fill that then got rejected — an entry they would go hunting for.
        const logger = makeCapturingLogger();
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('a', 900, 9000), libraryPhoto('b', 800, 8000)]);
        const getImageData = jest.fn(async () => ({ votes: 5, views: 9, achievements: [] }));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: false, raw: { success: false } });

        await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        const warnings = logger.__level.warning.mock.calls.map(([msg]) => msg);
        expect(warnings.some((m) => m.includes('chosen on past performance'))).toBe(false);
    });

    test('a multi-slot fill explains only the popularity-decided entries, not a theme match', async () => {
        // Regression guard: picked[0] is not a safe stand-in for "the
        // popularity pick". Here slot 1 goes to a genuine theme match, so
        // naming it would claim "nothing matched the theme" about a photo that
        // did — and leave the actually-contested entry unexplained.
        const logger = makeCapturingLogger();
        const photos = [
            { ...allowedPhoto('pink', ['Pink', 'Flower'], 5000), votes: 0, views: 1 },
            libraryPhoto('tiedA', 900, 4000),
            libraryPhoto('tiedB', 100, 3000),
        ];
        const getImageData = jest.fn(async (id) =>
            id === 'tiedB'
                ? { votes: 90000, views: 100, achievements: [] }
                : { votes: 10, views: 900, achievements: [] },
        );

        const result = await fillChallengeNow(makeChallenge({ maxSubmits: 3, entries: [{ id: 'e1' }] }), 'tok', 'all', {
            settings: makeSettings({ autoSubmit: true }),
            logger,
            getEligiblePhotos: jest.fn().mockResolvedValue(photos),
            getImageData,
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });

        expect(result.success).toBe(true);
        const explanation = logger.__level.warning.mock.calls
            .map(([msg]) => msg)
            .find((m) => m.includes('chosen on past performance'));
        expect(explanation).toBeDefined();
        expect(explanation).toContain('tiedB');
        expect(explanation).not.toContain('pink');
    });

    test('a get_image_data outage still completes the fill', async () => {
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('soccer', 1203, 9000), libraryPhoto('portfolio', 400, 1000)]);
        const getImageData = jest.fn().mockRejectedValue(new Error('429 Too Many Requests'));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        const result = await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        // Degrades to views/date ranking rather than failing.
        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['soccer'], 'tok');
    });

    test('a fill with no getImageData injected ranks by library data alone', async () => {
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('soccer', 1203, 9000), libraryPhoto('portfolio', 400, 1000)]);
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        const result = await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: makeSettings({ autoSubmit: true }),
            logger: makeLogger(),
            getEligiblePhotos,
            submitToChallenge,
        });

        expect(result).toBe('submitted');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['soccer'], 'tok');
    });

    test('the emergency-fill stand-down probe never triggers enrichment', async () => {
        // autoSubmit still owns this challenge and its must-tag filter matches, so
        // the probe stands down. That path runs on every scheduler cycle inside
        // the emergency window — spending a burst of lookups there to submit
        // nothing is exactly what the seam placement avoids.
        const getImageData = jest.fn();
        const submitToChallenge = jest.fn();
        const challenge = makeChallenge({
            title: 'Your Legacy',
            url: 'your-legacy',
            closeIn: 60,
            entries: [{ id: 'e1' }],
        });

        const result = await maybeEmergencyFillChallenge(challenge, 'tok', NOW, {
            settings: makeSettings({
                autoSubmit: true,
                mustIncludeTags: ['boy'],
                // On-schedule (the sole due row is already satisfied; the next
                // row lands after this instant), so the probe — not a
                // behind-schedule batch — decides.
                schedule: [
                    { count: 1, seconds: 1800 },
                    { count: 4, seconds: 30 },
                ],
            }),
            logger: makeLogger(),
            getEligiblePhotos: jest.fn().mockResolvedValue([libraryPhoto('soccer', 1203, 9000)]),
            getImageData,
            submitToChallenge,
        });

        expect(result).toBe('skipped');
        expect(getImageData).not.toHaveBeenCalled();
        expect(submitToChallenge).not.toHaveBeenCalled();
    });

    test('a multi-slot batch enriches the photos contesting the later slots', async () => {
        // Regression guard for the multi-slot case: one on-theme leader plus a
        // pack tied behind it. Enrichment must still run for slots 2..N.
        const photos = [
            { ...allowedPhoto('pink', ['Pink', 'Flower'], 5000), votes: 0, views: 1 },
            libraryPhoto('tiedA', 900, 4000),
            libraryPhoto('tiedB', 100, 3000),
        ];
        const getImageData = jest.fn(async (id) =>
            id === 'tiedB'
                ? { votes: 90000, views: 100, achievements: [] }
                : { votes: 10, views: 900, achievements: [] },
        );
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        const result = await fillChallengeNow(
            makeChallenge({ maxSubmits: 3, entries: [{ id: 'e1' }] }), // 2 free slots
            'tok',
            'all',
            {
                settings: makeSettings({ autoSubmit: true }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue(photos),
                getImageData,
                submitToChallenge,
            },
        );

        expect(result.success).toBe(true);
        // 'pink' takes slot 1 on theme; the contested pair was measured, so the
        // 90k-vote photo takes slot 2 despite having far fewer views.
        expect(getImageData).toHaveBeenCalledWith('tiedA', 'tok');
        expect(getImageData).toHaveBeenCalledWith('tiedB', 'tok');
        expect(getImageData).not.toHaveBeenCalledWith('pink', 'tok');
        expect(submitToChallenge).toHaveBeenCalledWith('c1', ['pink', 'tiedB'], 'tok');
    });

    test('a mock-mode fill measures stats but never persists them', async () => {
        // Mock photo ids pass cacheKeyFor, so without the persist guard every
        // mock fill would write mock numbers into the real photo-stats.json —
        // the same leak the get-photo-stats handler already guards.
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('soccer', 1203, 9000), libraryPhoto('portfolio', 400, 1000)]);
        const getImageData = jest.fn(async () => ({ votes: 500, views: 10, achievements: [] }));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        const result = await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: invalid<jest.MockedObject<FillSettings>>({
                ...makeSettings({ autoSubmit: true }),
                getSetting: jest.fn((key: string) => key === 'mock'),
            }),
            logger: makeLogger(),
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        expect(result).toBe('submitted');
        expect(getImageData).toHaveBeenCalled(); // ranking still read the mock stats
        expect(statsStoreData).toBeNull(); // none of them reached the shared cache file
    });

    test('a real-mode fill still persists stat lookups', async () => {
        const getEligiblePhotos = jest
            .fn()
            .mockResolvedValue([libraryPhoto('soccer', 1203, 9000), libraryPhoto('portfolio', 400, 1000)]);
        const getImageData = jest.fn(async () => ({ votes: 500, views: 10, achievements: [] }));
        const submitToChallenge = jest.fn().mockResolvedValue({ ok: true, raw: { success: true } });

        const result = await maybeAutoFillChallenge(abstractChallenge(), 'tok', NOW, {
            settings: invalid<jest.MockedObject<FillSettings>>({
                ...makeSettings({ autoSubmit: true }),
                getSetting: jest.fn((key: string) => (key === 'mock' ? false : null)),
            }),
            logger: makeLogger(),
            getEligiblePhotos,
            getImageData,
            submitToChallenge,
        });

        expect(result).toBe('submitted');
        const raw = statsStoreData;
        if (typeof raw !== 'string') throw new Error('the stats cache file was not written');
        const parsed: unknown = JSON.parse(raw);
        const photos = isPlainObject(parsed) && isPlainObject(parsed.photos) ? parsed.photos : {};
        expect(Object.keys(photos).sort()).toEqual(['portfolio', 'soccer']);
    });

    describe('the votes the visual check weighs', () => {
        // One clear theme match and one off-theme photo: nothing is contested, so the pick itself looks no stats up
        // and the only lookups are the ones the visual check's votes loader makes.
        const soccerChallenge = () => abstractChallenge({ title: 'Soccer', url: 'soccer' });
        const library = () => [
            { ...libraryPhoto('goal', 10, 9000), labels: ['Soccer'] },
            { ...libraryPhoto('farm', 10, 8000), labels: ['Barn'] },
            { ...libraryPhoto('lake', 10, 7000), labels: ['Water'] },
        ];
        type LoaderOptions = {
            loadVotes: (ids: string[]) => Promise<Map<string, { votes: number; statsKnown: boolean }>>;
        };
        const askingRanker = (ask: string[], answers: Array<Map<string, unknown>> = []) =>
            jest.fn(async (_c: unknown, ids: string[], _e: unknown, want: number, options: LoaderOptions) => {
                answers.push(await options.loadVotes(ask));
                return ids.slice(0, want);
            });

        test('are read with the fill’s token, only for the photos the check asks about', async () => {
            const getImageData = jest.fn(async (_id: string | number, _token: string) => ({
                votes: 500,
                views: 10,
                achievements: [],
            }));
            const answers: Array<Map<string, unknown>> = [];
            const result = await maybeAutoFillChallenge(soccerChallenge(), 'tok-fill', NOW, {
                settings: makeSettings({ autoSubmit: true }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue(library()),
                getImageData,
                submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
                rankVisually: invalid(askingRanker(['goal', 'farm'], answers)),
            });
            expect(result).toBe('submitted');
            expect(getImageData.mock.calls.map(([id, token]) => [String(id), token]).sort()).toEqual([
                ['farm', 'tok-fill'],
                ['goal', 'tok-fill'],
            ]);
            expect(answers[0]).toEqual(
                new Map([
                    ['goal', { votes: 500, statsKnown: true }],
                    ['farm', { votes: 500, statsKnown: true }],
                ]),
            );
        });

        test('a mock-mode fill reads them but never persists them', async () => {
            const getImageData = jest.fn(async () => ({ votes: 500, views: 10, achievements: [] }));
            await maybeAutoFillChallenge(soccerChallenge(), 'tok', NOW, {
                settings: invalid<jest.MockedObject<FillSettings>>({
                    ...makeSettings({ autoSubmit: true }),
                    getSetting: jest.fn((key: string) => key === 'mock'),
                }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue(library()),
                getImageData,
                submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
                rankVisually: invalid(askingRanker(['goal', 'farm'])),
            });
            expect(getImageData).toHaveBeenCalled();
            expect(statsStoreData).toBeNull();
        });

        test('draw on a budget of the fill’s own: a later challenge keeps its lookups for contested ties', async () => {
            // Every lookup fails, which opens the fill's breaker after three; the voting pass's stays closed.
            const failing = jest.fn(async () => null);
            await maybeAutoFillChallenge(soccerChallenge(), 'tok', NOW, {
                settings: makeSettings({ autoSubmit: true }),
                logger: makeLogger(),
                getEligiblePhotos: jest.fn().mockResolvedValue(library()),
                getImageData: failing,
                submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
                rankVisually: invalid(askingRanker(['goal', 'farm', 'lake'])),
            });
            expect(failing).toHaveBeenCalledTimes(3);
            const working = jest.fn(async () => ({ votes: 1, views: 1, achievements: [] }));
            await photoStats.enrichCandidates([libraryPhoto('later', 1, 1)], 'tok', { getImageData: working });
            expect(working).toHaveBeenCalledTimes(1);
        });
    });

    test('a fill with no settings module at all still persists stat lookups', async () => {
        // fillChallengeNow runs without settings; absence must read as real
        // mode, not as "never persist".
        const getImageData = jest.fn(async () => ({ votes: 500, views: 10, achievements: [] }));
        const result = await fillChallengeNow(abstractChallenge({ maxSubmits: 2 }), 'tok', 'all', {
            logger: makeLogger(),
            getEligiblePhotos: jest
                .fn()
                .mockResolvedValue([libraryPhoto('soccer', 1203, 9000), libraryPhoto('portfolio', 400, 1000)]),
            getImageData,
            submitToChallenge: jest.fn().mockResolvedValue({ ok: true, raw: { success: true } }),
        });

        expect(result.success).toBe(true);
        expect(getImageData).toHaveBeenCalled();
        const raw = statsStoreData;
        if (typeof raw !== 'string') throw new Error('the stats cache file was not written');
        const parsed: unknown = JSON.parse(raw);
        const photos = isPlainObject(parsed) && isPlainObject(parsed.photos) ? parsed.photos : {};
        expect(Object.keys(photos).sort()).toEqual(['portfolio', 'soccer']);
    });
});

describe('the resolved submit schedule — literal and dynamic rows in one form', () => {
    const schedule = require('../../src/ts/core/services/autoFill/schedule') as typeof scheduleModule;
    const { known, absent, unknownOf } = require('../../src/ts/core/scenarios/valueState') as typeof valueStateModule;
    type Rows = ResolvedSubmitSchedule['rows'];

    const knownRow = (count: number, at: number): ResolvedSubmitSchedule['rows'][number] => ({
        count,
        state: 'known',
        at,
    });
    const absentRow = (count: number, reason = 'not-present'): ResolvedSubmitSchedule['rows'][number] => ({
        count,
        state: 'absent',
        reason,
    });
    const unknownRow = (count: number, reason = 'boost-timeout-malformed'): ResolvedSubmitSchedule['rows'][number] => ({
        count,
        state: 'unknown',
        reason,
    });
    const end = (rows: Rows): ResolvedSubmitSchedule => ({ alignment: 'end', rows });
    const absolute = (rows: Rows): ResolvedSubmitSchedule => ({ alignment: 'absolute', rows });

    describe('lowering the literal schedule', () => {
        test('each row becomes the instant its seconds before close name', () => {
            expect(schedule.lowerSubmitSchedule(DEFAULT_SCHEDULE, 10_000)).toEqual(
                end([knownRow(2, 8200), knownRow(3, 8800), knownRow(4, 9400)]),
            );
        });

        test('an off row (0 seconds) is checked before lowering: inactive, with the reason', () => {
            expect(schedule.lowerSubmitSchedule([{ count: 3, seconds: 0 }], 10_000)).toEqual(
                end([absentRow(3, 'off')]),
            );
        });

        test('a close time that cannot be read leaves no rows', () => {
            expect(schedule.lowerSubmitSchedule(DEFAULT_SCHEDULE, NaN)).toEqual(end([]));
        });
    });

    describe('the effective rows of one challenge', () => {
        const three = end([knownRow(2, 1), knownRow(3, 2), knownRow(4, 3)]);

        test('an end-aligned schedule shifts toward the end for a challenge with fewer photos', () => {
            expect(schedule.submitShift(three, 3)).toBe(1);
            expect(schedule.effectiveSubmitRows(three, 3)).toEqual([knownRow(2, 2), knownRow(3, 3)]);
            expect(schedule.effectiveSubmitRows(three, 4)).toEqual(three.rows);
        });

        test('an off literal row does not extend the span, a confirmed-absent dynamic row does', () => {
            expect(schedule.submitShift(end([knownRow(2, 1), knownRow(3, 2), absentRow(4, 'off')]), 3)).toBe(0);
            expect(schedule.submitShift(end([knownRow(2, 1), knownRow(3, 2), absentRow(4)]), 3)).toBe(1);
        });

        test('an absolute schedule keeps every count and ignores the rows above the capacity', () => {
            const rows = absolute([knownRow(1, 0), knownRow(2, 1), knownRow(3, 2), knownRow(4, 3)]);
            expect(schedule.submitShift(rows, 3)).toBe(0);
            expect(schedule.effectiveSubmitRows(rows, 3)).toEqual(rows.rows.slice(0, 3));
            expect(schedule.effectiveSubmitRows(rows, 4)).toEqual(rows.rows);
            expect(schedule.effectiveSubmitRows(rows, undefined)).toEqual([]);
        });
    });

    describe('what a schedule authorizes', () => {
        test('each known row that is due authorizes its count, and the largest wins whatever the order', () => {
            const rows = end([knownRow(4, 30), knownRow(2, 10), knownRow(3, 20)]);
            expect(schedule.authorizeSubmit(rows, 5, 1, 4)).toMatchObject({ authorizedCount: 0, exactTarget: 0 });
            expect(schedule.authorizeSubmit(rows, 10, 1, 4)).toMatchObject({ authorizedCount: 2 });
            expect(schedule.authorizeSubmit(rows, 25, 1, 4)).toMatchObject({ authorizedCount: 3 });
            expect(schedule.authorizeSubmit(rows, 99, 1, 4)).toMatchObject({ authorizedCount: 4 });
        });

        test('an unknown row cannot raise the count and does not cancel another row, but the exact target is unknown', () => {
            const rows = end([unknownRow(2), knownRow(3, 20)]);
            expect(schedule.authorizeSubmit(rows, 25, 1, 4)).toEqual({
                authorizedCount: 3,
                exactTarget: null,
                unknownReason: 'boost-timeout-malformed',
            });
            expect(schedule.authorizeSubmit(end([knownRow(2, 20), unknownRow(3)]), 25, 1, 4)).toMatchObject({
                authorizedCount: 2,
                exactTarget: null,
            });
        });

        test('a row the entries already satisfy needs no evidence', () => {
            const rows = end([unknownRow(2), knownRow(4, 50)]);
            expect(schedule.authorizeSubmit(rows, 25, 3, 4)).toEqual({
                authorizedCount: 0,
                exactTarget: 0,
                unknownReason: null,
            });
        });

        test('the first unsatisfied unknown row gives the reason', () => {
            const rows = end([unknownRow(2, 'first'), unknownRow(3, 'second')]);
            expect(schedule.authorizeSubmit(rows, 25, 1, 4).unknownReason).toBe('first');
        });

        test('an absent row is inactive', () => {
            expect(schedule.authorizeSubmit(end([absentRow(2)]), 25, 1, 4)).toEqual({
                authorizedCount: 0,
                exactTarget: 0,
                unknownReason: null,
            });
        });

        test('the count stays within the challenge’s photo limit, and a photo limit that is not a number authorizes nothing', () => {
            expect(schedule.authorizeSubmit(absolute([knownRow(4, 1)]), 5, 1, 3).authorizedCount).toBe(0);
            expect(schedule.authorizeSubmit(end([knownRow(2, 1)]), 5, 1, NaN).authorizedCount).toBe(0);
            expect(schedule.authorizeSubmit(end([knownRow(2, 1)]), 5, NaN, 4).authorizedCount).toBe(2);
        });
    });

    describe('the ceiling and the next threshold', () => {
        test('the ceiling is the highest count of a row that is known or an off literal row', () => {
            expect(schedule.submitCeiling(end([knownRow(2, 1), knownRow(3, 2)]), 4)).toBe(3);
            expect(schedule.submitCeiling(end([knownRow(2, 1), absentRow(4, 'off')]), 4)).toBe(4);
            expect(schedule.submitCeiling(end([knownRow(2, 1), absentRow(3), unknownRow(4)]), 4)).toBe(2);
        });

        test('the next threshold is the earliest unsatisfied known row, measured back from close', () => {
            const rows = end([knownRow(2, 8200), knownRow(3, 8800), unknownRow(4)]);
            expect(schedule.nextSubmitThresholdSec(rows, 1, 4, 10_000)).toBe(1800);
            expect(schedule.nextSubmitThresholdSec(rows, 2, 4, 10_000)).toBe(1200);
            // an unknown row supplies no deadline; every known row satisfied: none
            expect(schedule.nextSubmitThresholdSec(rows, 3, 4, 10_000)).toBe(0);
        });
    });

    describe('working a phase’s schedules out from evidence', () => {
        const ctx = {
            state: { phaseEnteredAt: 0, memory: {} },
            now: 1000,
            timezone: 'UTC',
            readSetting: (key: string) =>
                key === 'gone'
                    ? absent('not-present')
                    : key === 'broken'
                      ? unknownOf('broken-read', [])
                      : known(invalid({ kind: 'string', value: 'x' })),
        };
        const instant = (value: number) => invalid<ScenarioExpr>({ kind: 'literal', value, quantity: 'instant' });
        const duration = (value: number) => invalid<ScenarioExpr>({ kind: 'literal', value, quantity: 'duration' });
        const setting = (key: string) => invalid<ScenarioExpr>({ kind: 'setting', key, view: 'base' });

        test('a phase with no schedules resolves to none', () => {
            expect(schedule.evaluateSchedules({}, invalid(ctx))).toEqual({});
        });

        test('submit rows are known, absent or unknown, and an expression that is not an instant is unknown', () => {
            expect(
                schedule.evaluateSchedules(
                    {
                        submit: {
                            alignment: 'absolute',
                            rows: [
                                { count: 1, at: instant(500) },
                                { count: 2, at: setting('gone') },
                                { count: 3, at: setting('broken') },
                                { count: 4, at: duration(60) },
                            ],
                        },
                    },
                    invalid(ctx),
                ),
            ).toEqual({
                submit: {
                    alignment: 'absolute',
                    rows: [
                        knownRow(1, 500),
                        absentRow(2),
                        unknownRow(3, 'broken-read'),
                        unknownRow(4, 'not-an-instant'),
                    ],
                },
            });
        });

        test('a window needs both its instant and its duration: unknown wins over absent, absent over known', () => {
            const rows = schedule.evaluateSchedules(
                {
                    vote: {
                        rows: [
                            { at: instant(100), duration: duration(60) },
                            { at: instant(100), duration: duration(0) },
                            { at: instant(100), duration: duration(-5) },
                            { at: setting('gone'), duration: duration(60) },
                            { at: setting('gone'), duration: setting('broken') },
                            { at: instant(100), duration: instant(5) },
                            { at: setting('broken'), duration: duration(60) },
                        ],
                    },
                },
                invalid(ctx),
            ).vote?.rows;
            expect(rows).toEqual([
                { state: 'known', start: 100, end: 160 },
                { state: 'absent', reason: 'off' },
                { state: 'absent', reason: 'off' },
                { state: 'absent', reason: 'absent: not-present' },
                { state: 'unknown', reason: 'absent: not-present; broken-read' },
                { state: 'unknown', reason: 'not-a-duration' },
                { state: 'unknown', reason: 'broken-read' },
            ]);
        });

        test('a pause is capped at the longest pause a user may set; a vote window is not', () => {
            const rows = [{ at: instant(100), duration: duration(24 * 3600) }];
            expect(schedule.evaluateSchedules({ pause: { rows } }, invalid(ctx)).pause?.rows).toEqual([
                { state: 'known', start: 100, end: 100 + 720 * 60 },
            ]);
            expect(schedule.evaluateSchedules({ vote: { rows } }, invalid(ctx)).vote?.rows).toEqual([
                { state: 'known', start: 100, end: 100 + 24 * 3600 },
            ]);
        });
    });

    describe('the instants a published schedule can change at', () => {
        test('a known deadline, a known window start and the second after its end — and nothing for the rest', () => {
            expect(
                schedule.scheduleInstants({
                    submit: end([knownRow(2, 50), unknownRow(3), absentRow(4)]),
                    vote: {
                        rows: [
                            { state: 'known', start: 100, end: 160 },
                            { state: 'unknown', reason: 'r' },
                        ],
                    },
                    pause: {
                        rows: [
                            { state: 'absent', reason: 'off' },
                            { state: 'known', start: 200, end: 260 },
                        ],
                    },
                }),
            ).toEqual([50, 100, 161, 200, 261]);
            expect(schedule.scheduleInstants(undefined)).toEqual([]);
        });
    });
});

describe('a scenario phase’s dynamic submit schedule at the Auto-Submit trigger', () => {
    const dynamic = (rows: ResolvedSubmitSchedule['rows'], alignment: 'end' | 'absolute' = 'end') =>
        ({ kind: 'resolved', schedules: { submit: { alignment, rows } } }) as const;
    const withPhase = (
        read: ReturnType<NonNullable<FillSettings['getPhaseSchedules']>>,
        schedule = DEFAULT_SCHEDULE,
    ) => {
        const settings = makeSettings({ autoSubmit: true, schedule });
        settings.getPhaseSchedules = jest.fn(() => read);
        return settings;
    };
    const depsOf = (settings: FillSettings, logger = makeLogger()) => ({
        settings,
        logger,
        getEligiblePhotos: jest.fn(),
        submitToChallenge: jest.fn(),
    });
    const challengeWith = (entries: number) =>
        makeChallenge({
            maxSubmits: 4,
            closeIn: 1000,
            entries: Array.from({ length: entries }, (_unused, i) => ({ id: `e${i}` })),
        });
    const warnings = (logger: MockFillLogger) =>
        logger.withCategory.mock.results.flatMap(({ value }) =>
            (value as jest.MockedObject<CategoryLogger>).warning.mock.calls.map(([message]) => message),
        );

    test('it replaces the literal schedule: a due known row is due even where the literal one is not', () => {
        const settings = withPhase(dynamic([{ count: 2, state: 'known', at: NOW - 1 }]), []);
        const result = resolveAutoSubmitDue(challengeWith(1), NOW, depsOf(settings));
        expect(result).toMatchObject({ due: true, authorization: { desired: 2, authorizer: 'relative' } });
        // the literal setting is not read while the phase holds a dynamic schedule
        expect(settings.getEffectiveSetting).not.toHaveBeenCalledWith('autoSubmitSchedule', expect.anything());
    });

    test('an unknown row beside a known due one: the due row is authorized, the exact target is not known', () => {
        const settings = withPhase(
            dynamic([
                { count: 2, state: 'unknown', reason: 'boost-timeout-malformed' },
                { count: 3, state: 'known', at: NOW - 1 },
            ]),
        );
        const trigger = resolveAutoSubmitTrigger(challengeWith(1), 'c1', NOW, settings);
        expect(trigger).toMatchObject({ relativeTarget: 3, desired: 3, exactTarget: null, hasSchedule: true });
    });

    test('with no known row due, an unknown row alone is not due', () => {
        const settings = withPhase(dynamic([{ count: 2, state: 'unknown', reason: 'r' }]));
        expect(resolveAutoSubmitDue(challengeWith(1), NOW, depsOf(settings))).toEqual({
            due: false,
            status: 'skipped',
        });
    });

    test('a phase whose published settings cannot be read authorizes nothing: no schedule', () => {
        const settings = withPhase({ kind: 'unavailable', reason: 'expired' });
        expect(resolveAutoSubmitDue(challengeWith(1), NOW, depsOf(settings))).toEqual({
            due: false,
            status: 'no-schedule',
        });
    });

    test('a phase with no submit schedule of its own keeps the literal setting', () => {
        for (const read of [{ kind: 'none' }, { kind: 'resolved', schedules: {} }] as const) {
            const settings = withPhase(read);
            expect(resolveAutoSubmitDue(challengeWith(2), NOW, depsOf(settings))).toMatchObject({
                due: true,
                authorization: { desired: 3 },
            });
        }
    });

    test('a schedule with a row still to be told is not known to top out; one without is', () => {
        const topOut = (rows: ResolvedSubmitSchedule['rows']) => {
            const logger = makeLogger();
            const result = resolveAutoSubmitDue(challengeWith(2), NOW, depsOf(withPhase(dynamic(rows)), logger));
            expect(result).toEqual({ due: false, status: 'skipped' });
            return warnings(logger);
        };
        expect(topOut([{ count: 2, state: 'known', at: NOW - 1 }])).toEqual([
            expect.stringContaining('schedule tops out at 2 entries'),
        ]);
        expect(
            topOut([
                { count: 2, state: 'known', at: NOW - 1 },
                { count: 3, state: 'unknown', reason: 'r' },
            ]),
        ).toEqual([]);
    });

    test('the emergency gate reads the same: a known top-out stands the probe down, an unknown row does not', () => {
        const gate = (rows: ResolvedSubmitSchedule['rows']) =>
            evaluateEmergencyFill(challengeWith(2), 'c1', withPhase(dynamic(rows)), NOW);
        expect(gate([{ count: 2, state: 'known', at: NOW - 1 }])).toMatchObject({ desired: 2, probeApplies: false });
        expect(
            gate([
                { count: 2, state: 'known', at: NOW - 1 },
                { count: 3, state: 'unknown', reason: 'r' },
            ]),
        ).toMatchObject({ desired: 2, probeApplies: true });
    });

    test('the shift note names the image of the end-aligned row; an absolute schedule has none', async () => {
        for (const [alignment, note] of [
            ['end', 'follows the Image'],
            ['absolute', undefined],
        ] as const) {
            const logger = makeLogger();
            const settings = withPhase(
                dynamic(
                    [
                        { count: 2, state: 'known', at: NOW - 3 },
                        { count: 3, state: 'known', at: NOW - 2 },
                        { count: 4, state: 'known', at: NOW - 1 },
                    ],
                    alignment,
                ),
            );
            const challenge = makeChallenge({ maxSubmits: 3, entries: [{ id: 'e1' }] });
            const result = await maybeAutoFillChallenge(challenge, 'tok', NOW, {
                ...depsOf(settings, logger),
                getEligiblePhotos: jest.fn(async () => [allowedPhoto('photo')]),
                submitToChallenge: jest.fn(async () => invalid({ ok: true, raw: { success: true } })),
                rankVisually: jest.fn(async (_challenge, ids, _eligible, wantCount) => ids.slice(0, wantCount)),
            });
            expect(result).toBe('submitted');
            const successes = logger.withCategory.mock.results.flatMap(({ value }) =>
                (value as jest.MockedObject<CategoryLogger>).success.mock.calls.map(([message]) => String(message)),
            );
            expect(successes.some((message) => message.includes('follows the Image'))).toBe(note !== undefined);
        }
    });
});
