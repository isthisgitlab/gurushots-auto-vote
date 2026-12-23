import { createBookmarkletLibraryHandlers } from '../../../src/ts/shells/bookmarklet/bridge/library';
import { readPageLibrary } from '../../../src/ts/shells/bookmarklet/pageLibrary';
import { readPageOpenLibrary } from '../../../src/ts/shells/bookmarklet/pageOpenLibrary';
import { clearLibraryCache, dropContext } from '../../../src/ts/core/services/libraryCache';
import { createSearchPhotoTags } from '../../../src/ts/core/ipc/actions/library';
import type { PageChallenge, SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

jest.mock('../../../src/ts/shells/bookmarklet/pageAdapter', () => ({
    __esModule: true,
    readPageAccount: () => 'account',
}));
jest.mock('../../../src/ts/shells/bookmarklet/pageLibrary', () => ({ __esModule: true, readPageLibrary: jest.fn() }));
jest.mock('../../../src/ts/shells/bookmarklet/pageOpenLibrary', () => ({
    __esModule: true,
    readPageOpenLibrary: jest.fn(),
}));
const read = jest.mocked(readPageLibrary);
const target = { id: 'challenge' } as PageChallenge;
const angular = {} as SiteAngular;
const handlers = createBookmarkletLibraryHandlers({
    doc: document,
    angular,
    accountId: 'account',
    findChallenge: () => target,
});

beforeEach(() => read.mockReset());

test('maps a library page and preserves the server eligibility mark', async () => {
    read.mockResolvedValue({ success: true, items: [{ id: 'photo', labels: ['cat'], permission: { allowed: true } }] });
    const result = await handlers['get-library-photos'](null, 'challenge', ' cat ', 'fresh', 'swap', 0);
    expect(result).toMatchObject({
        success: true,
        photos: [{ id: 'photo', labels: ['cat'], allowed: true }],
        memberId: 'account',
        allowedKnown: true,
        truncated: false,
    });
    expect(read).toHaveBeenCalledWith(
        document,
        angular,
        'account',
        target,
        expect.objectContaining({ search: 'cat', usage: 'swap', start: 0 }),
    );
});

test('rejects invalid arguments and reports an unreadable first page', async () => {
    expect(await handlers['get-library-photos'](null, 'challenge', null, 'fresh', 'submit', -1)).toEqual({
        success: false,
        error: 'invalid-args',
    });
    expect(read).not.toHaveBeenCalled();
    read.mockResolvedValue(null);
    expect(await handlers['get-library-photos'](null, 'challenge', null, 'fresh', 'submit', 0)).toEqual({
        success: false,
        error: 'library-read-failed',
    });
});

test('preserves earlier photos when a later page fails', async () => {
    read.mockResolvedValueOnce({
        success: true,
        items: Array.from({ length: 100 }, (_, index) => ({ id: `photo${index}` })),
    }).mockResolvedValueOnce(null);
    const result = await handlers['get-library-photos'](null, 'challenge', 'unique', 'fresh', 'submit', 0, 200);
    expect(result).toMatchObject({ success: true, truncated: true, nextStart: 100 });
    if (result.success) expect(result.photos).toHaveLength(100);
});

test('rejects reads without an account or challenge context', async () => {
    const unavailable = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => null,
        isReady: () => false,
    });
    expect(await unavailable['get-library-photos'](null, 'challenge')).toEqual({
        success: false,
        error: 'library-read-failed',
    });
    const missing = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => null,
        isReady: () => true,
    });
    expect(await missing['get-library-photos'](null)).toEqual({ success: false, error: 'no-challenge-context' });
});

test('caches a fresh listing and returns it without another site read', async () => {
    clearLibraryCache();
    const local = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => target,
    });
    read.mockResolvedValueOnce({ success: true, items: [{ id: 'photo' }] });
    expect(await local['get-library-photos'](null, 'challenge')).toMatchObject({ success: true, preview: false });
    expect(await local['get-library-photos'](null, 'challenge', null, 'cached')).toMatchObject({
        success: true,
        preview: false,
        photos: [{ id: 'photo' }],
    });
    expect(read).toHaveBeenCalledTimes(1);
    clearLibraryCache();
});

test('filters invalid, repeated and already winning photos from an open library', async () => {
    const open = jest.mocked(readPageOpenLibrary);
    open.mockResolvedValueOnce({
        success: true,
        items: [
            null,
            { id: 'bad id' },
            { id: 'won', permission: { allowed: false, message: 'has won a challenge' } },
            { id: 'good' },
            { id: 'good' },
        ],
    });
    const local = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => null,
    });
    expect(await local['get-library-photos'](null, 'open', 'cat', 'fresh', 'submit', 1, 10, 'votes')).toMatchObject({
        success: true,
        wonIds: ['won'],
        wonCount: 1,
        photos: [{ id: 'good' }],
        nextStart: 101,
    });
    expect(open).toHaveBeenCalledWith(document, angular, 'account', expect.objectContaining({ c_id: 'open' }));
});

test('does not cache a response after the library epoch changes', async () => {
    clearLibraryCache();
    read.mockImplementationOnce(async () => {
        dropContext('challenge');
        return { success: true, items: [] };
    });
    const local = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => target,
    });
    expect(await local['get-library-photos'](null, 'challenge')).toMatchObject({ success: true });
    const cached = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => null,
    });
    expect(await cached['get-library-photos'](null, null, null, 'cached')).toEqual({
        success: false,
        error: 'no-challenge-context',
    });
});

test('fails a read if readiness changes while the page loads', async () => {
    let ready = true;
    read.mockImplementationOnce(async () => {
        ready = false;
        return { success: true, items: [] };
    });
    const local = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => target,
        isReady: () => ready,
    });
    expect(await local['get-library-photos'](null, 'challenge')).toEqual({
        success: false,
        error: 'library-read-failed',
    });
});

test('reports a tag session that lost authentication', async () => {
    const search = createSearchPhotoTags(() => ({ ok: true, read: async () => null }));
    expect(await search(null, 'cat')).toEqual({ success: false, error: 'No authentication token found' });
});

test('rejects tag searches without a string before authorizing', async () => {
    const authorize = jest.fn(() => ({ ok: true as const, read: async () => [] }));
    const search = createSearchPhotoTags(authorize);
    expect(await search(null)).toEqual({ success: false, error: 'invalid-args' });
    expect(authorize).not.toHaveBeenCalled();
});

test.each([undefined, 0, 5])('stops a full listing at the requested batch boundary, start %s', async (start) => {
    let index = 0;
    read.mockImplementation(async () => ({
        success: true,
        items: Array.from({ length: 100 }, () => ({
            id: `p${index++}`,
            permission: { allowed: true },
        })),
    }));
    const local = createBookmarkletLibraryHandlers({
        doc: document,
        angular,
        accountId: 'account',
        findChallenge: () => target,
    });
    const result = await local['get-library-photos'](
        null,
        'challenge',
        null,
        'fresh',
        'submit',
        start,
        start === 5 ? 100 : undefined,
        'votes',
    );
    expect(result).toMatchObject({
        success: true,
        truncated: true,
        nextStart: (start ?? 0) + (start === undefined ? 1000 : 100),
    });
});

test('supersedes a waiting library read with a newer request', async () => {
    jest.useFakeTimers();
    try {
        let release: (value: object) => void = () => {};
        read.mockImplementationOnce(
            () =>
                new Promise<object>((resolve) => {
                    release = resolve;
                }),
        );
        read.mockResolvedValue({ success: true, items: [] });
        const local = createBookmarkletLibraryHandlers({
            doc: document,
            angular,
            accountId: 'account',
            findChallenge: () => target,
        });
        const first = local['get-library-photos'](null, 'challenge', 'one');
        const displaced = local['get-library-photos'](null, 'challenge', 'two');
        const last = local['get-library-photos'](null, 'challenge', 'three');
        expect(await displaced).toEqual({ success: false, error: 'superseded' });
        release({ success: true, items: [] });
        expect(await first).toMatchObject({ success: true });
        await jest.runAllTimersAsync();
        expect(await last).toMatchObject({ success: true });
    } finally {
        jest.useRealTimers();
    }
});
