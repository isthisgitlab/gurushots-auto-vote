jest.mock('../../../src/ts/core/platform/port', () => ({ platform: jest.fn() }));

import { listPageChallenges } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import { preparePageSnapTurbo } from '../../../src/ts/shells/bookmarklet/pageSnapTurbo';
import { platform } from '../../../src/ts/core/platform/port';
import { snapScoreResult, snapVoteResult } from '../../../src/ts/core/voting/snapCodec';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import { invalid } from '../../helpers/invalid';

const imageId = 'a'.repeat(32);
const memberId = 'b'.repeat(32);

test('keeps malformed score responses unresolved', () => {
    expect(snapScoreResult(null, true)).toMatchObject({ ok: false, unclear: true, serverAnswered: false });
});

function fixture() {
    document.body.innerHTML = '<ng1-challenges-joined><challenges-item></challenges-item></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const challenge = {
        id: 'challenge',
        title: 'Title',
        type: 'flash',
        start_time: new Date(1000),
        close_time: new Date(2000),
        entries: 1,
        players: 2,
        member: { ranking: { exposure: { exposure_factor: 50 } } },
    };
    const controller = { challenge };
    let response: unknown = {
        success: true,
        session_type: '2.0',
        session_id: 'session',
        position: 0,
        caption: 'Question',
        images: [{ image_id: imageId, member_id: memberId }],
    };
    const request = jest.fn((_input: object) => ({
        subscribe: (observer: { next(value: unknown): void }) => {
            observer.next(response);
            return { unsubscribe: () => {} };
        },
    }));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({
                get: (name) =>
                    name === 'MemberService' ? { getCurrentMember: () => member } : { requestService: { request } },
            }),
        }),
    };
    jest.mocked(platform).mockReturnValue(
        invalid({ capabilities: { snapAllowed: true }, assets: { visionModel: { bundled: async () => true } } }),
    );
    const target = listPageChallenges(document, angular, 'account')?.[0];
    if (!target) throw new Error('Missing fixture challenge');
    const transport = preparePageSnapTurbo(document, angular, 'account', target);
    if (!transport) throw new Error('Missing fixture transport');
    return {
        transport,
        angular,
        target,
        member,
        request,
        setResponse: (value: unknown) => {
            response = value;
        },
    };
}

test('opens photo Snap with supported flags and sends the current answer', async () => {
    const f = fixture();
    expect(await f.transport.startTurboSession('challenge', '')).toMatchObject({ kind: 'snap', sessionId: 'session' });
    expect(f.request).toHaveBeenCalledWith(
        expect.objectContaining({
            endPoint: 'start_turbo_session',
            body: {
                challenge_id: 'challenge',
                supports_pairs: true,
                supports_scores: true,
                supports_scored_pairs: true,
                supports_ranked: true,
            },
        }),
    );
    f.setResponse({ success: true, completed: true, community_pct: 75 });
    expect(await f.transport.submitSnapVote('session', imageId, 'yes', '')).toMatchObject({
        ok: true,
        completed: true,
        communityPct: 75,
    });
    expect(f.request).toHaveBeenLastCalledWith(
        expect.objectContaining({
            endPoint: 'submit_snap_vote',
            body: { session_id: 'session', image_id: imageId, vote: 'yes' },
        }),
    );
});

test('keeps an unclear answer unresolved and prevents another request', async () => {
    const f = fixture();
    await f.transport.startTurboSession('challenge', '');
    f.setResponse(null);
    expect(await f.transport.submitSnapVote('session', imageId, 'yes', '')).toMatchObject({ unclear: true });
    expect(await f.transport.submitSnapVote('session', imageId, 'yes', '')).toMatchObject({ unclear: true });
    expect(f.request).toHaveBeenCalledTimes(2);
});

test('does not open a session when browser inference is unavailable', async () => {
    const f = fixture();
    jest.mocked(platform).mockReturnValue(
        invalid({ capabilities: { snapAllowed: true }, assets: { visionModel: { bundled: async () => false } } }),
    );
    expect(await f.transport.startTurboSession('challenge', '')).toBeNull();
    expect(f.request).not.toHaveBeenCalled();
});

test('rejects a pair game without pairs and blocks a changed account', async () => {
    const f = fixture();
    f.setResponse({
        success: true,
        session_type: '2.0',
        session_id: 'session',
        kind: 'pair',
        position: 0,
        caption: 'Question',
        images: [{ image_id: imageId, member_id: memberId }],
    });
    expect(await f.transport.startTurboSession('challenge', '')).toBeNull();
    f.member.id = 'other';
    await expect(f.transport.startTurboSession('challenge', '')).rejects.toThrow();
});

test('preserves scored video and an explicit too-early refusal', async () => {
    const f = fixture();
    f.setResponse({
        success: true,
        session_type: '2.0',
        session_id: 'session',
        kind: 'score',
        max_score: 5,
        position: 0,
        caption: 'Question',
        images: [
            {
                image_id: imageId,
                member_id: memberId,
                media_type: 'video',
                duration_ms: 5000,
                media_url: 'https://media.gurushots.com/video.mp4',
            },
        ],
    });
    expect(await f.transport.startTurboSession('challenge', '')).toMatchObject({ kind: 'score', maxScore: 5 });
    f.setResponse({ success: false, too_early: true, retry_after_ms: 100 });
    expect(await f.transport.submitSnapScore('session', imageId, 3, '')).toMatchObject({
        ok: false,
        tooEarly: true,
        serverAnswered: true,
    });
    f.setResponse({ success: true, completed: true });
    expect(await f.transport.submitSnapScore('session', imageId, 3, '')).toMatchObject({ ok: true, completed: true });
});

test('rejects mismatched sessions and answers without sending a vote', async () => {
    const f = fixture();
    await f.transport.startTurboSession('challenge', '');
    expect(await f.transport.submitSnapVote('other', imageId, 'yes', '')).toMatchObject({ unclear: true });
    expect(await f.transport.submitSnapVote('session', 'other', 'yes', '')).toMatchObject({ unclear: true });
    expect(await f.transport.submitSnapScore('session', imageId, 3, '')).toMatchObject({ unclear: true });
    expect(f.request).toHaveBeenCalledTimes(1);
});

test.each([null, {}, { success: false }, { success: true, session_type: '1.0' }])(
    'handles Snap start response %#',
    async (response) => {
        const f = fixture();
        f.setResponse(response);
        if (response === null || !('success' in response)) {
            await expect(f.transport.startTurboSession('challenge', '')).rejects.toThrow('Action unavailable');
        } else if (response.success === false) {
            expect(await f.transport.startTurboSession('challenge', '')).toBeNull();
        } else {
            expect(await f.transport.startTurboSession('challenge', '')).toEqual({ kind: 'classic' });
        }
    },
);

test.each(['error', 'complete', 'throw'] as const)('rejects a failed Snap subscription: %s', async (mode) => {
    const f = fixture();
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            if (mode === 'throw') throw new Error('offline');
            const full = observer as typeof observer & { error(): void; complete(): void };
            if (mode === 'error') full.error();
            else full.complete();
            return { unsubscribe: () => {} };
        },
    }));
    await expect(f.transport.startTurboSession('challenge', '')).rejects.toThrow('Action unavailable');
});

test('marks a failed score request unclear and prevents a repeat', async () => {
    const f = fixture();
    f.setResponse({
        success: true,
        session_type: '2.0',
        session_id: 'session',
        kind: 'score',
        max_score: 5,
        position: 0,
        caption: 'Question',
        images: [
            {
                image_id: imageId,
                member_id: memberId,
                media_type: 'video',
                duration_ms: 5000,
                media_url: 'https://media.gurushots.com/video.mp4',
            },
        ],
    });
    await expect(f.transport.startTurboSession('challenge', '')).resolves.toMatchObject({ kind: 'score' });
    f.setResponse(null);
    expect(await f.transport.submitSnapScore('session', imageId, 3, '')).toMatchObject({ unclear: true });
    expect(await f.transport.submitSnapScore('session', imageId, 3, '')).toMatchObject({ unclear: true });
    expect(f.request).toHaveBeenCalledTimes(2);
});

test('rejects invalid Snap setup, missing service and account changes during a request', async () => {
    const f = fixture();
    expect(preparePageSnapTurbo(document, f.angular, '', f.target)).toBeNull();
    f.member.id = 'other';
    expect(preparePageSnapTurbo(document, f.angular, 'account', f.target)).toBeNull();
    f.member.id = 'account';
    const original = f.angular.element;
    f.angular.element = (element) => ({
        ...original(element),
        injector: () => ({ get: (name) => (name === 'MemberService' ? { getCurrentMember: () => f.member } : null) }),
    });
    await expect(f.transport.startTurboSession('challenge', '')).rejects.toThrow();
    f.angular.element = original;
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            f.member.id = 'other';
            observer.next({ success: false });
            return { unsubscribe: () => {} };
        },
    }));
    await expect(f.transport.startTurboSession('challenge', '')).rejects.toThrow();
});

test('rejects an asynchronous Snap unsubscribe failure', async () => {
    const f = fixture();
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            queueMicrotask(() => {
                observer.next({ success: false });
                observer.next(null);
            });
            return {
                unsubscribe: () => {
                    throw new Error('unsubscribe');
                },
            };
        },
    }));
    await expect(f.transport.startTurboSession('challenge', '')).rejects.toThrow();
});

test('rejects duplicate Snap photos', async () => {
    const f = fixture();
    f.setResponse({
        success: true,
        session_type: '2.0',
        session_id: 'session',
        position: 0,
        caption: 'Question',
        images: [
            { image_id: imageId, member_id: memberId },
            { image_id: imageId, member_id: memberId },
        ],
    });
    expect(await f.transport.startTurboSession('challenge', '')).toBeNull();
});

test('uses empty defaults for an invalid vote response', () => {
    expect(snapVoteResult(null)).toMatchObject({ ok: false, completed: false, communityPct: null, errorCode: null });
});

test('blocks overlapping Snap requests', async () => {
    const f = fixture();
    let deliver = (): void => {};
    f.request.mockImplementation(() => ({
        subscribe: (observer) => {
            deliver = () => observer.next({ success: false });
            return { unsubscribe: () => {} };
        },
    }));
    const first = f.transport.startTurboSession('challenge', '');
    await Promise.resolve();
    await expect(f.transport.startTurboSession('challenge', '')).rejects.toThrow();
    deliver();
    await expect(first).resolves.toBeNull();
});

test('times out a silent Snap request', async () => {
    jest.useFakeTimers();
    try {
        const f = fixture();
        const unsubscribe = jest.fn();
        f.request.mockReturnValue({ subscribe: () => ({ unsubscribe }) });
        const pending = f.transport.startTurboSession('challenge', '');
        const result = expect(pending).rejects.toThrow('Action unavailable');
        await Promise.resolve();
        jest.advanceTimersByTime(30_000);
        await result;
        expect(unsubscribe).toHaveBeenCalled();
    } finally {
        jest.useRealTimers();
    }
});

test('leaves a refused vote at the current position', async () => {
    const f = fixture();
    await f.transport.startTurboSession('challenge', '');
    f.setResponse({ success: false });
    expect(await f.transport.submitSnapVote('session', imageId, 'yes', '')).toMatchObject({
        ok: false,
        unclear: false,
    });
    f.setResponse({ success: true });
    expect(await f.transport.submitSnapVote('session', imageId, 'yes', '')).toMatchObject({ ok: true });
});

test('does not repeat an unresolved vote for the same photo', async () => {
    const f = fixture();
    await f.transport.startTurboSession('challenge', '');
    f.setResponse(null);
    expect(await f.transport.submitSnapVote('session', imageId, 'no', '')).toMatchObject({ unclear: true });
    expect(await f.transport.submitSnapVote('session', imageId, 'no', '')).toMatchObject({ unclear: true });
    expect(f.request).toHaveBeenCalledTimes(2);
});

test('blocks an invalid vote without sending it', async () => {
    const f = fixture();
    await f.transport.startTurboSession('challenge', '');
    expect(await f.transport.submitSnapVote('session', imageId, invalid<'yes' | 'no'>('maybe'), '')).toMatchObject({
        unclear: true,
    });
    expect(f.request).toHaveBeenCalledTimes(1);
});

const ids = ['a', 'c', 'd'].map((seed) => seed.repeat(32));
const item = (id: string) => ({ image_id: id, member_id: memberId });
const roundSession = (kind: string, extra: Record<string, unknown>) => ({
    success: true,
    session_type: '2.0',
    session_id: 'session',
    position: 0,
    caption: 'Question',
    kind,
    ...extra,
});
const pairs = [
    { pair_id: 'p0', left: item(ids[0]), right: item(ids[1]) },
    { pair_id: 'p1', left: item(ids[0]), right: item(ids[2]) },
];
const sets = [{ set_id: 's0', media_type: 'image', items: ids.map(item) }];
const sessions = {
    pair: roundSession('pair', { pairs }),
    scored: roundSession('scored_pair', { max_score: 5, pairs }),
    all: roundSession('ranked', { ranking_mode: 'all', items_per_round: 3, sets }),
    best: roundSession('ranked', { ranking_mode: 'best', items_per_round: 3, sets }),
};
const pairAnswer = { kind: 'pair', pairId: 'p0', winnerImageId: ids[1], decisionMs: 5 } as const;
const scoredAnswer = { kind: 'scored_pair', pairId: 'p0', leftScore: 1, rightScore: 5, decisionMs: 5 } as const;
const rankedAnswer = { kind: 'ranked' as const, setId: 's0', imageIds: [ids[2], ids[0], ids[1]], decisionMs: 5 };

async function opened(session: unknown) {
    const f = fixture();
    f.setResponse(session);
    await f.transport.startTurboSession('challenge', '');
    f.setResponse({ success: true, community_pct: 60 });
    return f;
}

test.each([
    [sessions.pair, pairAnswer, 'submit_snap_pair_vote', { pair_id: 'p0', winner_image_id: ids[1], decision_ms: 5 }],
    [
        sessions.scored,
        scoredAnswer,
        'submit_snap_pair_score',
        { pair_id: 'p0', left_score: 1, right_score: 5, decision_ms: 5 },
    ],
    [
        sessions.all,
        rankedAnswer,
        'submit_snap_ranking',
        { set_id: 's0', image_ids: [ids[2], ids[0], ids[1]], decision_ms: 5 },
    ],
    [
        sessions.best,
        { ...rankedAnswer, imageIds: [ids[2]] },
        'submit_snap_ranking',
        { set_id: 's0', image_ids: [ids[2]], decision_ms: 5 },
    ],
] as const)('sends a round answer with a plain body %#', async (session, answer, endPoint, body) => {
    const f = await opened(session);
    const sent = answer.kind === 'ranked' ? { ...answer, imageIds: [...answer.imageIds] } : answer;

    expect(await f.transport.submitSnapRound('session', sent, '')).toMatchObject({ ok: true, communityPct: 60 });
    expect(f.request).toHaveBeenLastCalledWith(
        expect.objectContaining({ endPoint, body: { session_id: 'session', ...body } }),
    );
});

test('moves to the next round only after a landed answer', async () => {
    const f = await opened(sessions.pair);
    const next = { ...pairAnswer, pairId: 'p1', winnerImageId: ids[2] };

    expect(await f.transport.submitSnapRound('session', next, '')).toMatchObject({ unclear: true });
    await f.transport.submitSnapRound('session', pairAnswer, '');
    expect(await f.transport.submitSnapRound('session', next, '')).toMatchObject({ ok: true });
    // Both rounds are answered: there is no round left to answer.
    expect(await f.transport.submitSnapRound('session', next, '')).toMatchObject({ unclear: true });
    expect(f.request).toHaveBeenCalledTimes(3);
});

test.each([
    [sessions.pair, { ...pairAnswer, pairId: 'p1' }],
    [sessions.pair, { ...pairAnswer, winnerImageId: ids[2] }],
    [sessions.pair, scoredAnswer],
    [sessions.scored, { ...scoredAnswer, leftScore: 0 }],
    [sessions.scored, { ...scoredAnswer, rightScore: 6 }],
    [sessions.scored, { ...scoredAnswer, rightScore: 2.5 }],
    [sessions.all, { ...rankedAnswer, setId: 's1' }],
    [sessions.all, { ...rankedAnswer, imageIds: [ids[0]] }],
    [sessions.all, { ...rankedAnswer, imageIds: [ids[0], ids[0], ids[1]] }],
    [sessions.all, { ...rankedAnswer, imageIds: [ids[0], ids[1], 'other'] }],
    [sessions.best, rankedAnswer],
])('blocks a round answer that does not fit the current round %#', async (session, answer) => {
    const f = await opened(session);

    expect(await f.transport.submitSnapRound('session', invalid(answer), '')).toMatchObject({ unclear: true });
    expect(f.request).toHaveBeenCalledTimes(1);
});

test('blocks a round answer for another session, or for a photo game', async () => {
    const pair = await opened(sessions.pair);
    expect(await pair.transport.submitSnapRound('other', pairAnswer, '')).toMatchObject({ unclear: true });
    expect(pair.request).toHaveBeenCalledTimes(1);

    const photo = fixture();
    expect(await photo.transport.submitSnapRound('session', pairAnswer, '')).toMatchObject({ unclear: true });
    await photo.transport.startTurboSession('challenge', '');
    expect(await photo.transport.submitSnapRound('session', pairAnswer, '')).toMatchObject({ unclear: true });
    expect(photo.request).toHaveBeenCalledTimes(1);
});

test('keeps an unanswered round unresolved and sends nothing more', async () => {
    const f = await opened(sessions.pair);
    f.setResponse(null);

    expect(await f.transport.submitSnapRound('session', pairAnswer, '')).toMatchObject({ unclear: true });
    expect(await f.transport.submitSnapRound('session', pairAnswer, '')).toMatchObject({ unclear: true });
    expect(f.request).toHaveBeenCalledTimes(2);
});
