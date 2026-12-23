import { createPageLibraryStrategy } from '../../../src/ts/shells/bookmarklet/pageLibraryStrategy';
import { readPageLibrary } from '../../../src/ts/shells/bookmarklet/pageLibrary';
import { readPageAccount } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import { readPageOpenLibrary } from '../../../src/ts/shells/bookmarklet/pageOpenLibrary';
import { invalid } from '../../helpers/invalid';
import type { PageChallenge, SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

jest.mock('../../../src/ts/shells/bookmarklet/pageLibrary', () => ({ __esModule: true, readPageLibrary: jest.fn() }));
jest.mock('../../../src/ts/shells/bookmarklet/pageAdapter', () => ({ __esModule: true, readPageAccount: jest.fn() }));
jest.mock('../../../src/ts/shells/bookmarklet/pageOpenLibrary', () => ({
    __esModule: true,
    readPageOpenLibrary: jest.fn(),
}));
const read = jest.mocked(readPageLibrary);
const account = jest.mocked(readPageAccount);
const target = { id: 'challenge' } as PageChallenge;
const image = jest.fn().mockResolvedValue({ success: true, data: { id: 'photo', votes: 4 } });
const tags = jest.fn().mockResolvedValue({ items: ['  Cat ', '', 2] });
const angular: SiteAngular = {
    element: () => ({
        controller: () => null,
        injector: () => ({ get: () => ({ getImageData: image, searchAutocomplete: tags }) }),
    }),
};
const strategy = createPageLibraryStrategy({
    doc: document,
    angular,
    accountId: 'account',
    findChallenge: () => target,
});

beforeEach(() => {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    account.mockReturnValue('account');
    read.mockReset();
    image.mockClear();
    tags.mockClear();
});

test('reads and walks the site library with usage and paging', async () => {
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a', permission: { allowed: true } }] });
    const result = await strategy.getEligiblePhotosWalk('challenge', '', { limit: 1, maxKept: 1, usage: 'swap' });
    expect(result).toMatchObject({ items: [{ id: 'a' }], truncated: true, nextStart: 1, stop: 'batch' });
    expect(read).toHaveBeenCalledWith(
        document,
        angular,
        'account',
        target,
        expect.objectContaining({ usage: 'swap', limit: 1 }),
    );
});

test('uses the site service for stats and tag search', async () => {
    expect(await strategy.getImageData('photo', '')).toEqual({ id: 'photo', votes: 4 });
    expect(await strategy.searchTagAutocomplete('', 'cat', 'account')).toEqual(['cat']);
    expect(image).toHaveBeenCalledWith('photo');
    expect(tags).toHaveBeenCalledWith('cat', 'account');
    expect(await strategy.getCurrentMemberProfile('')).toEqual({ id: 'account', userName: '' });
});

test('rejects a changed account and reports a failed library read', async () => {
    account.mockReturnValue('other');
    expect(await strategy.getImageData('photo', '')).toBeNull();
    expect(await strategy.searchTagAutocomplete('', 'cat', 'account')).toEqual([]);
    expect(await strategy.getCurrentMemberProfile('')).toBeNull();
    const state = { firstPageFailed: false };
    expect(await strategy.getEligiblePhotos('challenge', '', { readState: state })).toEqual([]);
    expect(state.firstPageFailed).toBe(true);
    expect(image).not.toHaveBeenCalled();
});

test('discards a library response if the account changes during the read', async () => {
    read.mockImplementation(async () => {
        account.mockReturnValue('other');
        return { success: true, items: [{ id: 'a' }] };
    });
    const state = { firstPageFailed: false };
    const result = await strategy.getEligiblePhotosWalk('challenge', '', { readState: state });
    expect(result).toMatchObject({ items: [], truncated: true, stop: 'failed' });
    expect(state.firstPageFailed).toBe(true);
});

test('reports later page failure and retains the earlier photos', async () => {
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }] }).mockResolvedValueOnce(null);
    const state = { firstPageFailed: false, truncated: false };
    const result = await strategy.getEligiblePhotosWalk('challenge', '', { limit: 1, readState: state });
    expect(result).toMatchObject({ items: [{ id: 'a' }], stop: 'failed', nextStart: 1, truncated: true });
    expect(state).toEqual({ firstPageFailed: false, truncated: true });
});

test('deduplicates photos and tracks skipped photos across pages', async () => {
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }, { id: 'b' }] });
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }, { id: 'c' }] });
    read.mockResolvedValueOnce({ success: true, items: [] });
    const result = await strategy.getEligiblePhotosWalk('challenge', '', {
        limit: 2,
        skip: (photo) => photo.id === 'b',
    });
    expect(result).toMatchObject({ items: [{ id: 'a' }, { id: 'c' }], skipped: ['b'], stop: 'end' });
});

test('handles invalid library responses and returns valid suggested identifiers', async () => {
    read.mockResolvedValueOnce({ success: true, items: [{ id: 3 }] });
    const state = { firstPageFailed: false, truncated: false };
    expect(await strategy.getEligiblePhotos('challenge', '', { readState: state })).toEqual([]);
    expect(state.firstPageFailed).toBe(true);
    read.mockResolvedValueOnce({ success: true, items: [], suggested: [{ id: 4 }, { id: 'a' }, {}, null] });
    expect(await strategy.getLibrarySuggestedIds('challenge', '')).toEqual(['4', 'a']);
    read.mockResolvedValueOnce({ success: false });
    expect(await strategy.getLibrarySuggestedIds('challenge', '')).toBeNull();
});

test('returns empty results when site services fail', async () => {
    image.mockRejectedValueOnce(new Error('offline'));
    tags.mockRejectedValueOnce(new Error('offline'));
    expect(await strategy.getImageData('photo', '')).toBeNull();
    expect(await strategy.searchTagAutocomplete('', 'cat', 'account')).toEqual([]);
    expect(await strategy.searchTagAutocomplete('', 'x', 'account')).toEqual([]);
    expect(await strategy.searchTagAutocomplete('', 'cat', 'other')).toEqual([]);
    document.body.innerHTML = '';
    expect(await strategy.getImageData('photo', '')).toBeNull();
    expect(await strategy.searchTagAutocomplete('', 'cat', 'account')).toEqual([]);
});

test('stops at the time budget after a full page', async () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValueOnce(100).mockReturnValue(120);
    try {
        read.mockResolvedValue({ success: true, items: [{ id: 'a' }] });
        const state = { firstPageFailed: false, truncated: false };
        expect(
            await strategy.getEligiblePhotosWalk('challenge', '', { limit: 1, budgetMs: 10, readState: state }),
        ).toMatchObject({ items: [{ id: 'a' }], stop: 'budget', nextStart: 1 });
        expect(state.truncated).toBe(true);
        expect(read).toHaveBeenCalledTimes(1);
    } finally {
        clock.mockRestore();
    }
});

test('stops at the page cap when the server repeats a full page', async () => {
    read.mockResolvedValue({ success: true, items: [{ id: 'a' }] });
    const result = await strategy.getEligiblePhotosWalk('challenge', '', { limit: 1 });
    expect(result).toMatchObject({ items: [{ id: 'a' }], stop: 'page-cap', nextStart: 10 });
    expect(read).toHaveBeenCalledTimes(10);
});

test('caps the extended walk when all repeated photos are skipped', async () => {
    read.mockResolvedValue({ success: true, items: [{ id: 'a' }] });
    const result = await strategy.getEligiblePhotosWalk('challenge', '', { limit: 1, skip: () => true });
    expect(result).toMatchObject({ items: [], skipped: ['a'], stop: 'page-cap', nextStart: 20 });
    expect(read).toHaveBeenCalledTimes(20);
});

test('stops when skipped-page walk has kept the maximum number of unique photos', async () => {
    let index = 0;
    read.mockImplementation(async () => ({ success: true, items: [{ id: String(index++) }] }));
    const result = await strategy.getEligiblePhotosWalk('challenge', '', { limit: 1, skip: () => false });
    expect(result).toMatchObject({ stop: 'batch', nextStart: 10, skipped: [] });
    expect(result.items).toHaveLength(10);
});

test('counts only eligible photos toward the batch and removes recovered skipped ids', async () => {
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }, { id: 'b' }] });
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }, { id: 'c' }] });
    let skipA = true;
    const result = await strategy.getEligiblePhotosWalk('challenge', '', {
        limit: 2,
        maxKept: 1,
        skip: (photo) => {
            if (photo.id !== 'a') return false;
            const skip = skipA;
            skipA = false;
            return skip;
        },
        counts: (photo) => photo.id === 'c',
    });
    expect(result).toMatchObject({ items: [{ id: 'b' }, { id: 'a' }, { id: 'c' }], skipped: [], stop: 'batch' });
});

test('marks a full single page as truncated and supports paginated reads', async () => {
    const state = { firstPageFailed: false, truncated: false };
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }] });
    expect(await strategy.getEligiblePhotos('challenge', '', { limit: 1, readState: state })).toEqual([{ id: 'a' }]);
    expect(state.truncated).toBe(true);
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'b' }] });
    expect(await strategy.getEligiblePhotos('challenge', '', { limit: 2, paginate: true })).toEqual([{ id: 'b' }]);
});

test('handles first-page failure, including when no read state is supplied', async () => {
    read.mockResolvedValue(null);
    const state = { firstPageFailed: false };
    expect(await strategy.getEligiblePhotosWalk('challenge', '', { readState: state })).toMatchObject({
        stop: 'failed',
    });
    expect(state.firstPageFailed).toBe(true);
    expect(await strategy.getEligiblePhotosWalk('challenge', '')).toMatchObject({ stop: 'failed' });
});

test('does not mark an already kept photo as skipped', async () => {
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }] });
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'a' }] });
    read.mockResolvedValueOnce({ success: true, items: [] });
    let first = true;
    const result = await strategy.getEligiblePhotosWalk('challenge', '', {
        limit: 1,
        skip: () => {
            const skip = !first;
            first = false;
            return skip;
        },
    });
    expect(result).toMatchObject({ items: [{ id: 'a' }], skipped: [], stop: 'end' });
});

test('uses the open library when no joined challenge exists', async () => {
    jest.mocked(readPageOpenLibrary).mockResolvedValueOnce({ success: true, items: [{ id: 'open' }] });
    const open = createPageLibraryStrategy({ doc: document, angular, accountId: 'account' });
    expect(await open.getEligiblePhotos('open', '')).toEqual([{ id: 'open' }]);
});

test('handles thrown reads, missing suggested ids and default ordering', async () => {
    read.mockRejectedValueOnce(new Error('offline'));
    expect(await strategy.getEligiblePhotos('challenge', '')).toEqual([]);
    read.mockResolvedValueOnce({ success: true, items: [] });
    expect(await strategy.getLibrarySuggestedIds('challenge', '')).toEqual([]);
    read.mockResolvedValueOnce({ success: true, items: [] });
    expect(await strategy.getEligiblePhotos('challenge', '', { order: 'default' })).toEqual([]);
});

test('rejects incomplete site rest services', async () => {
    const broken: SiteAngular = { element: () => ({ controller: () => null, injector: () => ({ get: () => ({}) }) }) };
    const missing = createPageLibraryStrategy({ doc: document, angular: broken, accountId: 'account' });
    expect(await missing.getImageData('photo', '')).toBeNull();
    expect(await missing.searchTagAutocomplete('', 'cat', 'account')).toEqual([]);
});

test('handles a stale account without read state and non-string tag input', async () => {
    read.mockImplementationOnce(async () => {
        account.mockReturnValue('other');
        return { success: true, items: [] };
    });
    expect(await strategy.getEligiblePhotosWalk('challenge', '')).toMatchObject({ stop: 'failed' });
    expect(await strategy.searchTagAutocomplete('', invalid<string>(null), 'account')).toEqual([]);
});
