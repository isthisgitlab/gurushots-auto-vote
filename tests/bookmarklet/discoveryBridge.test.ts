/** @jest-environment @happy-dom/jest-environment */
import { getPageDiscovery } from '../../src/ts/shells/bookmarklet/bridge/discovery';
import { readPageDiscovery } from '../../src/ts/shells/bookmarklet/pageDiscovery';
import { readPageAccount } from '../../src/ts/shells/bookmarklet/pageAdapter';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import type { SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';

jest.mock('../../src/ts/shells/bookmarklet/pageDiscovery', () => ({ __esModule: true, readPageDiscovery: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({ __esModule: true, readPageAccount: jest.fn() }));

const angular: SiteAngular = {
    element: () => {
        throw new Error('unexpected page access');
    },
};
const item = { id: 'challenge', title: 'Title', start_time: 1, close_time: 2, entries: 1, players: 2 };

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(readPageAccount).mockReturnValue('account');
});

test('rejects a failed open list or changed account', async () => {
    jest.mocked(readPageDiscovery).mockResolvedValue(null);
    await expect(getPageDiscovery(document, angular, 'account')).resolves.toMatchObject({ success: false, items: [] });
    jest.mocked(readPageDiscovery).mockResolvedValue([item]);
    jest.mocked(readPageAccount).mockReturnValue('other');
    await expect(getPageDiscovery(document, angular, 'account')).resolves.toMatchObject({ success: false, items: [] });
});

test.each(['open', 'upcoming'] as const)('rejects failure to persist the %s scope', async (failed) => {
    jest.mocked(readPageDiscovery).mockResolvedValue([item]);
    const remember = jest.fn(async (filter: 'open' | 'upcoming') => filter !== failed);
    await expect(getPageDiscovery(document, angular, 'account', remember)).resolves.toMatchObject({
        success: false,
        items: [],
    });
    expect(remember).toHaveBeenCalledWith(failed, ['challenge']);
});

jest.mock('../../src/ts/core/settings', () => ({
    __esModule: true,
    captureInstallationSettings: jest.fn(() => ({ ok: true, values: { discoverUpcomingHours: 24 } })),
    rememberOpenChallengeIds: jest.fn(),
    rememberUpcomingChallenges: jest.fn(),
    getUpcomingChallengeIds: jest.fn(() => ['old', 'upcoming']),
}));
jest.mock('../../src/ts/core/services/discoverChallenges', () => ({
    __esModule: true,
    mergeDiscoverLists: jest.fn(({ open, upcoming }: { open: Challenge[]; upcoming: Challenge[] }) => [
        ...open,
        ...upcoming,
    ]),
}));
jest.mock('../../src/ts/core/ipc/actions/chosenAnnotations', () => ({
    __esModule: true,
    chosenAnnotator: () => () => ({ chosen: true }),
}));
jest.mock('../../src/ts/core/services/openChallengeCache', () => ({
    __esModule: true,
    rememberOpenChallenges: jest.fn(),
}));

test('merges discovery lists, remembers scopes and retains lingering upcoming ids', async () => {
    const settings = await import('../../src/ts/core/settings');
    const cache = await import('../../src/ts/core/services/openChallengeCache');
    const upcoming = { ...item, id: 'upcoming' };
    jest.mocked(readPageDiscovery).mockResolvedValueOnce([item]).mockResolvedValueOnce([upcoming]);
    const remember = jest.fn(async () => true);
    const result = await getPageDiscovery(document, angular, 'account', remember);
    expect(result).toEqual({
        success: true,
        items: [
            { ...item, chosen: true },
            { ...upcoming, chosen: true },
        ],
    });
    expect(remember).toHaveBeenCalledWith('open', ['challenge']);
    expect(remember).toHaveBeenCalledWith('upcoming', ['upcoming']);
    expect(settings.rememberOpenChallengeIds).toHaveBeenCalledWith(['challenge']);
    expect(settings.rememberUpcomingChallenges).toHaveBeenCalledWith([upcoming]);
    expect(cache.rememberOpenChallenges).toHaveBeenCalledWith([item, upcoming], ['old']);
});

test('uses an empty upcoming list and zero horizon when settings cannot be read', async () => {
    const settings = await import('../../src/ts/core/settings');
    const { mergeDiscoverLists } = await import('../../src/ts/core/services/discoverChallenges');
    const cache = await import('../../src/ts/core/services/openChallengeCache');
    jest.mocked(readPageDiscovery).mockResolvedValueOnce([item]).mockResolvedValueOnce(null);
    jest.mocked(settings.captureInstallationSettings).mockReturnValueOnce({
        ok: false,
        key: 'discoverUpcomingHours',
        reason: 'unavailable',
    });
    jest.mocked(settings.getUpcomingChallengeIds).mockReturnValueOnce(null);
    await expect(getPageDiscovery(document, angular, 'account')).resolves.toMatchObject({ success: true });
    expect(mergeDiscoverLists).toHaveBeenCalledWith(expect.objectContaining({ upcoming: [], hours: 0 }));
    expect(settings.rememberUpcomingChallenges).not.toHaveBeenCalled();
    expect(cache.rememberOpenChallenges).toHaveBeenCalledWith([item], []);
});

test('rejects an account change after remembering scope', async () => {
    jest.mocked(readPageDiscovery).mockResolvedValue([item]);
    jest.mocked(readPageAccount).mockReturnValueOnce('account').mockReturnValueOnce('other');
    await expect(getPageDiscovery(document, angular, 'account')).resolves.toMatchObject({ success: false });
});
