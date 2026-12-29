/**
 * Tests for turbo.ts
 */

import PAIR_SESSION from '../fixtures/snapPairSession.json';
import type * as turboModule from '../../src/ts/core/api/turbo';
import type * as loggerModule from '../../src/ts/core/logger';
import type * as api_clientModule from '../../src/ts/core/api/api-client';

const {
    getChallengeTurbo,
    submitTurboSelection,
    applyTurbo,
    startTurboSession,
    submitSnapRound,
    submitSnapScore,
    submitSnapVote,
} = require('../../src/ts/core/api/turbo') as typeof turboModule;

jest.mock('../../src/ts/core/api/api-client', () => ({
    makePostRequest: jest.fn(),
    postOnce: jest.fn(),
    FORM_CONTENT_TYPE: 'application/x-www-form-urlencoded; charset=utf-8',
}));
jest.mock('../../src/ts/core/logger', () => ({
    __esModule: true,
    ...jest.requireActual<typeof loggerModule>('../../src/ts/core/logger'),
}));

describe('turbo', () => {
    const mockToken = 'test-token-123';
    const { makePostRequest, postOnce } = jest.mocked(
        require('../../src/ts/core/api/api-client') as typeof api_clientModule,
    );

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('getChallengeTurbo', () => {
        test('parses a successful battle set into normalized shape', async () => {
            makePostRequest.mockResolvedValueOnce({
                max_selections: 10,
                required_selections: 6,
                images: [
                    { is_success: null, first_image: { id: 'a1' }, second_image: { id: 'a2' } },
                    { is_success: null, first_image: { id: 'b1' }, second_image: { id: 'b2' } },
                ],
            });

            const result = await getChallengeTurbo('124113', mockToken);

            expect(makePostRequest).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest/get_challenge_turbo',
                expect.objectContaining({ 'x-token': mockToken, 'x-env': 'WEB', 'x-api-version': '13' }),
                'challenge_id=124113',
            );
            expect(result).toEqual({
                battles: [
                    { firstImageId: 'a1', secondImageId: 'a2', isSuccess: null },
                    { firstImageId: 'b1', secondImageId: 'b2', isSuccess: null },
                ],
                maxSelections: 10,
                requiredSelections: 6,
            });
        });

        test('returns null when response is empty', async () => {
            makePostRequest.mockResolvedValueOnce(null);
            const result = await getChallengeTurbo('124113', mockToken);
            expect(result).toBeNull();
        });

        test('returns null when images array is missing', async () => {
            makePostRequest.mockResolvedValueOnce({ success: false, error_code: 1105 });
            const result = await getChallengeTurbo('124113', mockToken);
            expect(result).toBeNull();
        });
    });

    describe('submitTurboSelection', () => {
        test('returns ok=true when the pick was correct', async () => {
            makePostRequest.mockResolvedValueOnce({
                is_successful_selection: true,
                state: 'IN_PROGRESS',
                scores: { first_image: 70, second_image: 30 },
                success: true,
            });

            const result = await submitTurboSelection('124113', 'a1', mockToken);

            expect(makePostRequest).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest/submit_challenge_turbo_selection',
                expect.objectContaining({ 'x-token': mockToken }),
                'challenge_id=124113&image_id=a1',
            );
            expect(result.ok).toBe(true);
            expect(result.state).toBe('IN_PROGRESS');
            expect(result.scores).toEqual({ first_image: 70, second_image: 30 });
        });

        test('returns ok=false when the pick was wrong', async () => {
            makePostRequest.mockResolvedValueOnce({
                is_successful_selection: false,
                state: 'IN_PROGRESS',
                scores: { first_image: 23, second_image: 77 },
                success: true,
            });

            const result = await submitTurboSelection('124113', 'a1', mockToken);

            expect(result.ok).toBe(false);
            expect(result.success).toBe(true);
        });

        test('surfaces error_code when the API returns success=false', async () => {
            makePostRequest.mockResolvedValueOnce({
                success: false,
                error_code: 1105,
                message: 'Turbo is not available, please try again',
            });

            const result = await submitTurboSelection('124113', 'a1', mockToken);

            expect(result.ok).toBe(false);
            expect(result.success).toBe(false);
            expect(result.errorCode).toBe(1105);
        });

        test('returns ok=false when the request fails outright', async () => {
            makePostRequest.mockResolvedValueOnce(null);
            const result = await submitTurboSelection('124113', 'a1', mockToken);
            expect(result.ok).toBe(false);
            expect(result.raw).toBeNull();
        });

        test('reports a WON state when the threshold is hit', async () => {
            makePostRequest.mockResolvedValueOnce({
                is_successful_selection: true,
                state: 'WON',
                scores: { first_image: 59, second_image: 41 },
                success: true,
            });

            const result = await submitTurboSelection('124113', 'a1', mockToken);
            expect(result.state).toBe('WON');
            expect(result.ok).toBe(true);
        });
    });

    describe('startTurboSession', () => {
        const hex = (seed: string) => seed.repeat(32).slice(0, 32);
        const IMG = { image_id: hex('a'), member_id: hex('b'), width: 1024, height: 1024 };
        const IMG2 = { image_id: hex('c'), member_id: hex('d') };
        const snap = {
            success: true,
            session_type: '2.0',
            session_id: 'sess-1',
            position: 1,
            caption: 'Does the soft, even light look natural?',
            sub_caption: null,
            images: [IMG, IMG2],
        };

        test('says it can play every Snap kind, so GuruShots does not answer with the classic game', async () => {
            makePostRequest.mockResolvedValueOnce(snap);

            await startTurboSession('124113', mockToken);

            expect(makePostRequest.mock.calls[0][2]).toBe(
                'challenge_id=124113&supports_pairs=true&supports_scores=true&supports_scored_pairs=true&supports_ranked=true',
            );
        });

        test('posts the challenge id and normalizes a Snap session', async () => {
            makePostRequest.mockResolvedValueOnce(snap);

            const result = await startTurboSession('124113', mockToken);

            expect(makePostRequest).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest/start_turbo_session',
                expect.objectContaining({ 'x-token': mockToken, 'x-env': 'WEB', 'x-api-version': '13' }),
                expect.stringContaining('challenge_id=124113&'),
            );
            expect(result).toEqual({
                kind: 'snap',
                sessionId: 'sess-1',
                position: 1,
                caption: 'Does the soft, even light look natural?',
                images: [
                    { imageId: hex('a'), memberId: hex('b') },
                    { imageId: hex('c'), memberId: hex('d') },
                ],
            });
        });

        test('accepts only the legacy kind-less photo session and rejects explicit unknown kinds', async () => {
            makePostRequest.mockResolvedValueOnce(snap);
            expect(await startTurboSession(1, mockToken)).toEqual(expect.objectContaining({ kind: 'snap' }));

            for (const kind of ['', 'photo', 'snap', 'video']) {
                makePostRequest.mockResolvedValueOnce({ ...snap, kind });
                expect(await startTurboSession(1, mockToken)).toBeNull();
            }
        });

        test('session_type 1.0 is the classic game', async () => {
            makePostRequest.mockResolvedValueOnce({ session_type: '1.0', success: true });
            expect(await startTurboSession(1, mockToken)).toEqual({ kind: 'classic' });
        });

        test('null for a failed request, success other than true, or an unknown session_type', async () => {
            makePostRequest.mockResolvedValueOnce(null);
            expect(await startTurboSession(1, mockToken)).toBeNull();
            makePostRequest.mockResolvedValueOnce({ ...snap, success: false });
            expect(await startTurboSession(1, mockToken)).toBeNull();
            makePostRequest.mockResolvedValueOnce({ ...snap, session_type: '3.0' });
            expect(await startTurboSession(1, mockToken)).toBeNull();
        });

        test('null for a malformed Snap body', async () => {
            makePostRequest.mockResolvedValueOnce({ ...snap, session_id: 7 });
            expect(await startTurboSession(1, mockToken)).toBeNull();
            makePostRequest.mockResolvedValueOnce({ ...snap, session_id: '' });
            expect(await startTurboSession(1, mockToken)).toBeNull();
            makePostRequest.mockResolvedValueOnce({ ...snap, images: undefined });
            expect(await startTurboSession(1, mockToken)).toBeNull();
            makePostRequest.mockResolvedValueOnce({ ...snap, caption: null });
            expect(await startTurboSession(1, mockToken)).toBeNull();
        });

        test('null when the position is not an integer below the image count (every photo answered is not playable)', async () => {
            for (const position of [-1, 2, 3, 1.5, '1', null, undefined]) {
                makePostRequest.mockResolvedValueOnce({ ...snap, position });
                expect(await startTurboSession(1, mockToken)).toBeNull();
            }
            for (const position of [0, 1]) {
                makePostRequest.mockResolvedValueOnce({ ...snap, position });
                expect(await startTurboSession(1, mockToken)).toEqual(expect.objectContaining({ position }));
            }
        });

        test('null when the list is empty or any image is malformed, so the position never shifts', async () => {
            const malformed = [
                null,
                'i9',
                7,
                [],
                { image_id: '', member_id: hex('b') },
                { image_id: hex('a'), member_id: '' },
                { image_id: 5, member_id: hex('b') },
                { image_id: 'i1', member_id: 'm1' },
                { image_id: hex('a') },
            ];
            makePostRequest.mockResolvedValueOnce({ ...snap, images: [], position: 0 });
            expect(await startTurboSession(1, mockToken)).toBeNull();
            for (const bad of malformed) {
                makePostRequest.mockResolvedValueOnce({ ...snap, images: [IMG, bad] });
                expect(await startTurboSession(1, mockToken)).toBeNull();
            }
        });

        test('normalizes a fully valid scored video session and rejects malformed video metadata', async () => {
            const score = {
                success: true,
                session_type: '2.0',
                kind: 'score',
                session_id: 'score-1',
                position: 0,
                caption: 'Rate overall picture quality.',
                max_score: 7,
                images: [
                    {
                        image_id: hex('a'),
                        member_id: hex('b'),
                        media_type: 'video',
                        duration_ms: 5000,
                        media_url: 'https://media.gurushots.com/clip.mp4',
                    },
                ],
            };
            makePostRequest.mockResolvedValueOnce(score);
            expect(await startTurboSession(1, mockToken)).toEqual({
                kind: 'score',
                sessionId: 'score-1',
                position: 0,
                caption: 'Rate overall picture quality.',
                maxScore: 7,
                images: [
                    {
                        imageId: hex('a'),
                        memberId: hex('b'),
                        durationMs: 5000,
                        mediaUrl: 'https://media.gurushots.com/clip.mp4',
                    },
                ],
            });
            for (const image of [
                { ...score.images[0], media_type: 'image' },
                { ...score.images[0], duration_ms: 0 },
                { ...score.images[0], duration_ms: -5 },
                { ...score.images[0], duration_ms: Number.POSITIVE_INFINITY },
                { ...score.images[0], duration_ms: '5000' },
                { ...score.images[0], media_url: 'https://example.test/clip.mp4' },
                { ...score.images[0], media_url: 7 },
            ]) {
                makePostRequest.mockResolvedValueOnce({ ...score, images: [image] });
                expect(await startTurboSession(1, mockToken)).toBeNull();
            }
            makePostRequest.mockResolvedValueOnce({ ...score, images: [] });
            expect(await startTurboSession(1, mockToken)).toBeNull();
            for (const maxScore of [1, 3.5, undefined]) {
                makePostRequest.mockResolvedValueOnce({ ...score, max_score: maxScore });
                expect(await startTurboSession(1, mockToken)).toBeNull();
            }
        });

        test('uses what the server sends: a long clip, a fractional duration, a wide scale, a non-MP4 path', async () => {
            const score = {
                success: true,
                session_type: '2.0',
                kind: 'score',
                session_id: 'score-2',
                position: 0,
                caption: 'Rate it.',
                max_score: 20,
                images: [
                    {
                        image_id: hex('a'),
                        member_id: hex('b'),
                        media_type: 'video',
                        duration_ms: 121_000,
                        media_url: 'https://media.gurushots.com/clip.mov',
                    },
                    {
                        image_id: hex('c'),
                        member_id: hex('d'),
                        media_type: 'video',
                        duration_ms: 15_000.5,
                        media_url: 'https://media.gurushots.com/clip',
                    },
                    {
                        image_id: hex('e'),
                        member_id: hex('f'),
                        media_type: 'video',
                        duration_ms: 0.4,
                        media_url: 'https://media.gurushots.com/clip.mp4',
                    },
                ],
            };
            makePostRequest.mockResolvedValueOnce(score);

            const session = await startTurboSession(1, mockToken);

            expect(session).toMatchObject({ kind: 'score', maxScore: 20 });
            expect(session?.kind === 'score' ? session.images.map((image) => image.durationMs) : []).toEqual([
                121_000, 15_001, 1,
            ]);
        });

        test('requires a challenge id and a token', async () => {
            await expect(startTurboSession('', mockToken)).rejects.toThrow('turbo: challengeId is required');
            await expect(startTurboSession(1, '')).rejects.toThrow('turbo: token is required');
        });
    });

    describe('startTurboSession with rounds', () => {
        const session = (kind: string, extra: Record<string, unknown>) => ({
            success: true,
            session_type: '2.0',
            session_id: 'sess-2',
            position: 0,
            caption: 'Which image looks more like a real photograph?',
            sub_caption: null,
            kind,
            ...extra,
        });
        const hex = (seed: string) => seed.repeat(32).slice(0, 32);
        const image = (seed: string) => ({ image_id: hex(seed), member_id: hex('f'), width: 1024, height: 1024 });
        const video = (seed: string) => ({
            ...image(seed),
            media_type: 'video',
            duration_ms: 4000,
            media_url: `https://media.gurushots.com/${seed}.mp4`,
        });
        const parsedImage = (seed: string) => ({ imageId: hex(seed), memberId: hex('f') });
        const parsedVideo = (seed: string) => ({
            ...parsedImage(seed),
            durationMs: 4000,
            mediaUrl: `https://media.gurushots.com/${seed}.mp4`,
        });
        const pair = (left: unknown, right: unknown, id: unknown = 'pair-1') => ({
            pair_id: id,
            left,
            right,
            prompt_description: null,
            prompt: null,
            references: [],
        });
        const set = (items: unknown[], extra: Record<string, unknown> = {}) => ({
            set_id: 'set-1',
            media_type: 'image',
            items,
            ...extra,
        });
        const ranked = (sets: unknown[], extra: Record<string, unknown> = {}) =>
            session('ranked', { ranking_mode: 'all', items_per_round: 3, sets, ...extra });
        const open = async (body: object | null) => {
            makePostRequest.mockResolvedValueOnce(body);
            return startTurboSession(1, mockToken);
        };

        test('reads the captured pair session: ten pairs, images without a media_type', async () => {
            const result = await open(PAIR_SESSION);

            expect(result).toMatchObject({
                kind: 'pair',
                sessionId: PAIR_SESSION.session_id,
                position: 0,
                caption: 'Which image looks more like a real photograph?',
            });
            const rounds = result?.kind === 'pair' ? result.rounds : [];
            expect(rounds).toHaveLength(10);
            expect(rounds[0]).toEqual({
                roundId: PAIR_SESSION.pairs[0].pair_id,
                promptDescription: '',
                items: [PAIR_SESSION.pairs[0].left, PAIR_SESSION.pairs[0].right].map((side) => ({
                    imageId: side.image_id,
                    memberId: side.member_id,
                })),
            });
        });

        test('a pair can hold videos, and carries its description', async () => {
            const result = await open(
                session('pair', { pairs: [{ ...pair(video('a'), image('b')), prompt_description: 'No filters' }] }),
            );

            expect(result).toMatchObject({
                rounds: [{ promptDescription: 'No filters', items: [parsedVideo('a'), parsedImage('b')] }],
            });
        });

        test.each([
            ['images', image('a'), image('b')],
            ['videos', video('a'), video('b')],
        ])('reads a scored pair of %s with its scale', async (_name, left, right) => {
            for (const maxScore of [2, 10]) {
                expect(
                    await open(session('scored_pair', { max_score: maxScore, pairs: [pair(left, right)] })),
                ).toMatchObject({ kind: 'scored_pair', maxScore, rounds: [{ roundId: 'pair-1' }] });
            }
        });

        test('rejects a scored pair that mixes a photo and a video, or has a scale outside 2-10', async () => {
            const pairs = [pair(image('a'), image('b'))];
            for (const body of [
                session('scored_pair', { max_score: 5, pairs: [pair(video('a'), image('b'))] }),
                session('scored_pair', { max_score: 5, pairs: [pair(image('a'), video('b'))] }),
                session('scored_pair', { max_score: 1, pairs }),
                session('scored_pair', { max_score: 11, pairs }),
                session('scored_pair', { pairs }),
                session('scored_pair', { max_score: 5 }),
            ]) {
                expect(await open(body)).toBeNull();
            }
        });

        test.each(['all', 'best'])('reads ranked sets with ranking_mode %s', async (mode) => {
            const result = await open(
                ranked([set([image('a'), image('b'), image('c')], { prompt_description: 'Sharp' })], {
                    ranking_mode: mode,
                }),
            );

            expect(result).toEqual({
                kind: 'ranked',
                rankingMode: mode,
                sessionId: 'sess-2',
                position: 0,
                caption: 'Which image looks more like a real photograph?',
                rounds: [
                    {
                        roundId: 'set-1',
                        promptDescription: 'Sharp',
                        items: [parsedImage('a'), parsedImage('b'), parsedImage('c')],
                    },
                ],
            });
        });

        test('reads a set without a media_type as images', async () => {
            const result = await open(ranked([set([image('a'), image('b'), image('c')], { media_type: undefined })]));

            expect(result).toMatchObject({
                rounds: [{ items: [parsedImage('a'), parsedImage('b'), parsedImage('c')] }],
            });
        });

        test('takes the media type of a video set for its items', async () => {
            const bare = (seed: string) => ({ ...video(seed), media_type: undefined });
            const result = await open(
                ranked([set([bare('a'), video('b'), bare('c')], { media_type: 'video' })], { items_per_round: 3 }),
            );

            expect(result).toMatchObject({
                rounds: [{ items: [parsedVideo('a'), parsedVideo('b'), parsedVideo('c')] }],
            });
        });

        test('one malformed pair rejects the whole session', async () => {
            const good = pair(image('a'), image('b'));
            for (const bad of [
                null,
                'pair',
                pair(image('c'), image('d'), ''),
                pair(image('c'), image('d'), 7),
                pair(image('c'), null),
                pair(image('c'), image('c')),
                pair(image('c'), { image_id: 'x', member_id: hex('f') }),
                pair(image('c'), { ...image('d'), media_type: 'audio' }),
                pair(image('c'), { ...video('d'), media_url: 'https://example.test/d.mp4' }),
                pair(image('c'), { ...video('d'), duration_ms: 0 }),
            ]) {
                expect(await open(session('pair', { pairs: [good, bad] }))).toBeNull();
            }
            expect(await open(session('pair', { pairs: [] }))).toBeNull();
            expect(await open(session('pair', { pairs: 'none' }))).toBeNull();
            expect(await open(session('pair', { pairs: [good], position: 1 }))).toBeNull();
        });

        test('one malformed set, ranking mode or set size rejects the whole session', async () => {
            const items = [image('a'), image('b'), image('c')];
            const good = set(items);
            for (const bad of [
                null,
                set(items, { set_id: '' }),
                set(items, { set_id: 3 }),
                set(items, { media_type: 'audio' }),
                set([image('a'), image('b'), image('a')]),
                set([image('a'), image('b'), null]),
                set([image('a'), image('b'), video('c')]),
                set([image('a'), image('b')]),
                set(items, { items: 'none' }),
            ]) {
                expect(await open(ranked([good, bad]))).toBeNull();
            }
            for (const extra of [
                { ranking_mode: 'worst' },
                { ranking_mode: undefined },
                { items_per_round: 2 },
                { items_per_round: 6 },
                { items_per_round: '3' },
                { position: 1 },
                { sets: [] },
                { sets: undefined },
            ]) {
                expect(await open(ranked([good], extra))).toBeNull();
            }
        });

        test('rejects an unknown kind that carries rounds', async () => {
            expect(await open(session('triples', { pairs: [pair(image('a'), image('b'))] }))).toBeNull();
        });
    });

    describe('a Snap session the app cannot read', () => {
        const logger = require('../../src/ts/core/logger') as typeof loggerModule;
        let warning: jest.Mock<void, [string, unknown]>;

        beforeEach(() => {
            warning = jest.fn<void, [string, unknown]>();
            jest.spyOn(logger, 'withCategory').mockReturnValue({ ...logger.withCategory('turbo'), warning });
        });
        afterEach(() => jest.restoreAllMocks());

        test('is logged by its shape, without ids', async () => {
            makePostRequest.mockResolvedValueOnce({
                ...PAIR_SESSION,
                session_type: '3.0',
                kind: 'new-kind',
            });
            expect(await startTurboSession(1, mockToken)).toBeNull();
            expect(warning).toHaveBeenCalledTimes(1);
            const [message, data] = warning.mock.calls[0];
            expect(message).toBe('Snap game is in a form the app cannot read');
            expect(data).toEqual(
                expect.objectContaining({
                    sessionType: '3.0',
                    kind: 'new-kind',
                    position: 0,
                    pairs: 10,
                    images: 'undefined',
                }),
            );
            expect(JSON.stringify(data)).not.toContain(PAIR_SESSION.session_id);
        });

        test('is not what a failed request, a classic game or a readable game logs', async () => {
            for (const reply of [null, { success: true, session_type: '1.0' }, PAIR_SESSION]) {
                makePostRequest.mockResolvedValueOnce(reply);
                await startTurboSession(1, mockToken);
            }
            expect(warning).not.toHaveBeenCalled();
        });

        test.each([
            [300_000, 'score'],
            [300_001, undefined],
        ])('a clip of %i ms gives a session of kind %s', async (durationMs, kind) => {
            const hex = 'a'.repeat(32);
            makePostRequest.mockResolvedValueOnce({
                success: true,
                session_type: '2.0',
                session_id: 's',
                position: 0,
                caption: 'Rate it.',
                kind: 'score',
                max_score: 7,
                images: [
                    {
                        image_id: hex,
                        member_id: hex,
                        media_type: 'video',
                        duration_ms: durationMs,
                        media_url: 'https://media.gurushots.com/a.mp4',
                    },
                ],
            });
            expect((await startTurboSession(1, mockToken))?.kind).toBe(kind);
            const tooLong = ['Snap clip is too long to play', { durationMs }];
            expect(warning.mock.calls.some((call) => JSON.stringify(call) === JSON.stringify(tooLong))).toBe(!kind);
        });
    });

    describe('submitSnapRound', () => {
        const URL = 'https://api.gurushots.com/rest/';

        test.each([
            [
                'submit_snap_pair_vote',
                { kind: 'pair', pairId: 'p 1', winnerImageId: 'abc', decisionMs: 4200 },
                'session_id=sess&pair_id=p%201&winner_image_id=abc&decision_ms=4200',
            ],
            [
                'submit_snap_pair_score',
                { kind: 'scored_pair', pairId: 'p1', leftScore: 3, rightScore: 7, decisionMs: 0 },
                'session_id=sess&pair_id=p1&left_score=3&right_score=7&decision_ms=0',
            ],
            [
                'submit_snap_ranking',
                { kind: 'ranked', setId: 's1', imageIds: ['ccc', 'aaa', 'bbb'], decisionMs: 9000 },
                'session_id=sess&set_id=s1&image_ids%5B0%5D=ccc&image_ids%5B1%5D=aaa&image_ids%5B2%5D=bbb&decision_ms=9000',
            ],
        ] as const)('sends %s once, a ranking in order with indexed ids', async (endPoint, answer, data) => {
            postOnce.mockResolvedValueOnce({ kind: 'body', body: { success: true, community_pct: 67 } });
            const round = answer.kind === 'ranked' ? { ...answer, imageIds: [...answer.imageIds] } : answer;

            const result = await submitSnapRound('sess', round, mockToken);

            expect(postOnce).toHaveBeenCalledTimes(1);
            expect(postOnce).toHaveBeenCalledWith(
                `${URL}${endPoint}`,
                expect.objectContaining({ 'x-token': mockToken, 'x-env': 'WEB' }),
                data,
                true,
            );
            expect(makePostRequest).not.toHaveBeenCalled();
            expect(result).toMatchObject({ ok: true, communityPct: 67, unclear: false });
        });

        const answer = { kind: 'pair', pairId: 'p1', winnerImageId: 'abc', decisionMs: 1 } as const;

        test('keeps an unclear answer unclear and reads a refusal', async () => {
            postOnce.mockResolvedValueOnce({ kind: 'unclear' });
            expect(await submitSnapRound('sess', answer, mockToken)).toMatchObject({ ok: false, unclear: true });
            postOnce.mockResolvedValueOnce({ kind: 'refused', response: { too_early: true, retry_after_ms: 300 } });
            expect(await submitSnapRound('sess', answer, mockToken)).toMatchObject({
                ok: false,
                tooEarly: true,
                retryAfterMs: 300,
                unclear: false,
            });
        });

        test('requires a session id and a token', async () => {
            await expect(submitSnapRound('', answer, mockToken)).rejects.toThrow('turbo: sessionId is required');
            await expect(submitSnapRound('sess', answer, '')).rejects.toThrow('turbo: token is required');
            expect(postOnce).not.toHaveBeenCalled();
        });
    });

    describe('submitSnapVote', () => {
        test('posts the answer once and maps a counted vote', async () => {
            postOnce.mockResolvedValueOnce({ kind: 'body', body: { community_pct: 67, success: true } });

            const result = await submitSnapVote('sess-1', 'i1', 'yes', mockToken);

            expect(postOnce).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest/submit_snap_vote',
                expect.objectContaining({ 'x-token': mockToken, 'x-env': 'WEB' }),
                'session_id=sess-1&image_id=i1&vote=yes',
            );
            expect(makePostRequest).not.toHaveBeenCalled();
            expect(result).toEqual({
                ok: true,
                completed: false,
                communityPct: 67,
                errorCode: null,
                unclear: false,
                serverAnswered: true,
            });
        });

        test('the last answer reports completed', async () => {
            postOnce.mockResolvedValueOnce({
                kind: 'body',
                body: { community_pct: 40, success: true, completed: true },
            });
            expect(await submitSnapVote('s', 'i', 'no', mockToken)).toEqual({
                ok: true,
                completed: true,
                communityPct: 40,
                errorCode: null,
                unclear: false,
                serverAnswered: true,
            });
        });

        test('a dead session carries its error code', async () => {
            postOnce.mockResolvedValueOnce({
                kind: 'body',
                body: { success: false, error_code: 1105, message: 'Turbo is not available, please try again' },
            });
            expect(await submitSnapVote('s', 'i', 'no', mockToken)).toEqual({
                ok: false,
                completed: false,
                communityPct: null,
                errorCode: 1105,
                unclear: false,
                serverAnswered: true,
            });
        });

        test('a refusal is not ok and not unclear; an unclear answer is flagged', async () => {
            postOnce.mockResolvedValueOnce({ kind: 'refused' });
            expect(await submitSnapVote('s', 'i', 'yes', mockToken)).toEqual({
                ok: false,
                completed: false,
                communityPct: null,
                errorCode: null,
                unclear: false,
                serverAnswered: false,
            });
            postOnce.mockResolvedValueOnce({ kind: 'unclear' });
            expect(await submitSnapVote('s', 'i', 'yes', mockToken)).toEqual({
                ok: false,
                completed: false,
                communityPct: null,
                errorCode: null,
                unclear: true,
                serverAnswered: false,
            });
        });

        test('requires a session id, an image id and a token', async () => {
            await expect(submitSnapVote('', 'i', 'yes', mockToken)).rejects.toThrow('turbo: sessionId is required');
            await expect(submitSnapVote('s', '', 'yes', mockToken)).rejects.toThrow('turbo: imageId is required');
            await expect(submitSnapVote('s', 'i', 'yes', '')).rejects.toThrow('turbo: token is required');
        });
    });

    describe('submitSnapScore', () => {
        test('posts the integer score once and maps a completed answer', async () => {
            postOnce.mockResolvedValueOnce({
                kind: 'body',
                body: { success: true, completed: true, community_avg: 6.4 },
            });

            expect(await submitSnapScore('sess', 'image', 7, mockToken)).toEqual({
                ok: true,
                completed: true,
                communityAvg: 6.4,
                communityPct: null,
                tooEarly: false,
                retryAfterMs: null,
                sessionEnded: false,
                restartRequired: false,
                unclear: false,
                serverAnswered: true,
            });
            expect(postOnce).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest/submit_snap_score',
                expect.objectContaining({ 'x-token': mockToken }),
                'session_id=sess&image_id=image&score=7',
                true,
            );
        });

        test('maps body and 4xx refusal metadata without treating either refusal as landed', async () => {
            postOnce.mockResolvedValueOnce({
                kind: 'body',
                body: { success: false, too_early: true, retry_after_ms: 250 },
            });
            expect(await submitSnapScore('sess', 'image', 7, mockToken)).toEqual(
                expect.objectContaining({ ok: false, tooEarly: true, retryAfterMs: 250, serverAnswered: true }),
            );
            postOnce.mockResolvedValueOnce({ kind: 'refused', response: { too_early: true, retry_after_ms: 300 } });
            expect(await submitSnapScore('sess', 'image', 7, mockToken)).toEqual(
                expect.objectContaining({ ok: false, tooEarly: true, retryAfterMs: 300, serverAnswered: true }),
            );
            postOnce.mockResolvedValueOnce({
                kind: 'refused',
                response: { success: true, completed: true, session_ended: true },
            });
            expect(await submitSnapScore('sess', 'image', 7, mockToken)).toEqual(
                expect.objectContaining({ ok: false, completed: false, sessionEnded: true, serverAnswered: true }),
            );
            postOnce.mockResolvedValueOnce({ kind: 'refused' });
            expect(await submitSnapScore('sess', 'image', 7, mockToken)).toEqual(
                expect.objectContaining({ ok: false, unclear: false, serverAnswered: false }),
            );
            postOnce.mockResolvedValueOnce({ kind: 'unclear' });
            expect(await submitSnapScore('sess', 'image', 7, mockToken)).toEqual(
                expect.objectContaining({ ok: false, unclear: true, serverAnswered: false }),
            );
        });

        test('requires an integer score', async () => {
            await expect(submitSnapScore('sess', 'image', 2.5, mockToken)).rejects.toThrow(
                'turbo: score must be an integer',
            );
        });
    });

    describe('applyTurbo', () => {
        test('posts the entry image id and returns ok=true on success', async () => {
            makePostRequest.mockResolvedValueOnce({ success: true });

            const result = await applyTurbo('125305', 'entry-1', mockToken);

            expect(makePostRequest).toHaveBeenCalledWith(
                'https://api.gurushots.com/rest/set_challenge_turbo',
                expect.objectContaining({ 'x-token': mockToken }),
                'challenge_id=125305&image_id=entry-1',
            );
            expect(result).toEqual({ ok: true, raw: { success: true } });
        });

        test('returns ok=false when the request fails', async () => {
            makePostRequest.mockResolvedValueOnce(null);
            const result = await applyTurbo('125305', 'entry-1', mockToken);
            expect(result).toEqual({ ok: false, raw: null });
        });

        test('returns ok=false when API responds with success=false', async () => {
            makePostRequest.mockResolvedValueOnce({ success: false, error_code: 1106 });
            const result = await applyTurbo('125305', 'entry-1', mockToken);
            expect(result.ok).toBe(false);
            expect(result.raw).toEqual({ success: false, error_code: 1106 });
        });
    });
});
