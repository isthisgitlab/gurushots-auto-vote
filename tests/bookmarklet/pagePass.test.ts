/** @jest-environment @happy-dom/jest-environment */
import { createPagePass } from '../../src/ts/shells/bookmarklet/run/page';
import * as adapter from '../../src/ts/shells/bookmarklet/pageAdapter';
import type { PageBallot, PageChallenge, SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';

const angular: SiteAngular = { element: () => ({ controller: () => null, injector: () => undefined }) };

jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({
    closeUnselectedPageBallot: jest.fn(),
    listPageChallenges: jest.fn(),
    openPageChallenge: jest.fn(),
    readPageAccount: jest.fn(),
    readPageBallot: jest.fn(),
    enterPageBallot: jest.fn(),
    pageVerificationOrObstruction: jest.fn(),
}));

const challenge: PageChallenge = {
    id: 'fixture',
    title: 'Fixture',
    type: 'regular',
    start_time: 1,
    close_time: 2,
    entries: 1,
    players: 1,
    member: { ranking: { exposure: { exposure_factor: 30 } } },
    row: document.createElement('div'),
    controller: {},
};
const ballot: PageBallot = {
    accountId: 'fixture',
    challengeId: 'fixture',
    exposure: 30,
    voteLimit: 2,
    images: [{ id: 'photo', ratio: 10 }],
    modal: document.createElement('div'),
    controller: {},
    photos: [],
    photosBank: [],
};

beforeEach(() => {
    jest.clearAllMocks();
    document.body.innerHTML = '';
    jest.mocked(adapter.readPageAccount).mockReturnValue('fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValue([challenge]);
    jest.mocked(adapter.openPageChallenge).mockReturnValue(true);
    jest.mocked(adapter.readPageBallot).mockReturnValue(ballot);
    jest.mocked(adapter.pageVerificationOrObstruction).mockReturnValue(false);
});

test('a failed challenge listing blocks a pass', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValue(null);
    const page = createPagePass(document, angular, 'fixture', new AbortController().signal);
    expect(await page.challenges()).toEqual({ challenges: [], fetchFailed: true });
});

test('an aborted pass does not open a ballot', async () => {
    const abort = new AbortController();
    abort.abort();
    const page = createPagePass(document, angular, 'fixture', abort.signal);
    expect(await page.challenges()).toEqual({ challenges: [], fetchFailed: true });
    expect(adapter.openPageChallenge).not.toHaveBeenCalled();
});

test('maps the named live ballot to the shared voting pool', async () => {
    const page = createPagePass(document, angular, 'fixture', new AbortController().signal);
    expect(await page.challenges()).toEqual({ challenges: [challenge] });
    expect(await page.ballot(challenge)).toEqual({
        snapshot: ballot,
        pool: {
            challenge: { id: 'fixture', title: 'Fixture' },
            voting: { exposure: { exposure_factor: 30 } },
            images: ballot.images,
        },
        limit: 2,
    });
    expect(adapter.openPageChallenge).toHaveBeenCalledWith(document, angular, 'fixture', challenge);
});

test.each(['missing', 'open modal', 'cannot open', 'changed account', 'wrong challenge', 'verification'] as const)(
    'does not use a ballot when %s',
    async (scenario) => {
        const page = createPagePass(document, angular, 'fixture', new AbortController().signal);
        await page.challenges();
        if (scenario === 'missing') jest.mocked(adapter.listPageChallenges).mockReturnValue([]);
        if (scenario === 'missing') await page.challenges();
        if (scenario === 'open modal') document.body.append(document.createElement('modal-vote'));
        if (scenario === 'cannot open') jest.mocked(adapter.openPageChallenge).mockReturnValue(false);
        if (scenario === 'changed account') jest.mocked(adapter.readPageAccount).mockReturnValue(null);
        if (scenario === 'wrong challenge')
            jest.mocked(adapter.readPageBallot).mockReturnValue({ ...ballot, challengeId: 'other' });
        if (scenario === 'verification') jest.mocked(adapter.pageVerificationOrObstruction).mockReturnValue(true);
        expect(await page.ballot(challenge)).toBeNull();
    },
);

test('enters the greeting once and waits for the ballot', async () => {
    jest.useFakeTimers();
    try {
        jest.mocked(adapter.readPageBallot).mockReturnValueOnce(null).mockReturnValue(ballot);
        jest.mocked(adapter.enterPageBallot).mockReturnValue(true);
        const page = createPagePass(document, angular, 'fixture', new AbortController().signal);
        await page.challenges();
        const result = page.ballot(challenge);
        await jest.runAllTimersAsync();
        expect((await result)?.snapshot).toBe(ballot);
        expect(adapter.enterPageBallot).toHaveBeenCalledTimes(1);
    } finally {
        jest.useRealTimers();
    }
});

test('stops waiting when the ballot never becomes ready', async () => {
    jest.useFakeTimers();
    try {
        jest.mocked(adapter.readPageBallot).mockReturnValue(null);
        const page = createPagePass(document, angular, 'fixture', new AbortController().signal);
        await page.challenges();
        const result = page.ballot(challenge);
        await jest.runAllTimersAsync();
        expect(await result).toBeNull();
    } finally {
        jest.useRealTimers();
    }
});

test('releases an unused ballot through the page adapter', () => {
    const page = createPagePass(document, angular, 'fixture', new AbortController().signal);
    page.release?.(ballot);
    expect(adapter.closeUnselectedPageBallot).toHaveBeenCalledWith(document, angular, ballot);
});
