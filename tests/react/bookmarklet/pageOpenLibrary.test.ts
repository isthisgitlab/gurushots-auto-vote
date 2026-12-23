import { readPageOpenLibrary } from '../../../src/ts/shells/bookmarklet/pageOpenLibrary';
import { readPageDiscovery } from '../../../src/ts/shells/bookmarklet/pageDiscovery';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

jest.mock('../../../src/ts/shells/bookmarklet/pageDiscovery', () => ({
    __esModule: true,
    readPageDiscovery: jest.fn(),
}));
const challenge = { id: 'challenge', title: 'Title', start_time: 1, close_time: 2, entries: 0, players: 1 };
const query = { c_id: 'challenge', member_id: 'account', usage: 'submit' as const, limit: 10, start: 0, search: null };
function fixture() {
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const getPhotosPrivate = jest.fn(async () => ({ success: true, items: [{ id: 'photo' }] }));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: (name) => (name === 'MemberService' ? { getCurrentMember: () => member } : { getPhotosPrivate }),
            }),
        }),
    };
    return { member, angular, getPhotosPrivate };
}

test('reads site photos while the candidate remains open', async () => {
    const f = fixture();
    jest.mocked(readPageDiscovery).mockResolvedValue([challenge]);
    await expect(readPageOpenLibrary(document, f.angular, 'account', query)).resolves.toEqual({
        success: true,
        items: [{ id: 'photo' }],
    });
    expect(f.getPhotosPrivate).toHaveBeenCalledWith(query);
});

test('rejects a candidate that closed while photos loaded', async () => {
    const f = fixture();
    jest.mocked(readPageDiscovery).mockResolvedValueOnce([challenge]).mockResolvedValueOnce([]);
    await expect(readPageOpenLibrary(document, f.angular, 'account', query)).resolves.toBeNull();
});

test('reads upcoming challenges and rejects invalid requests', async () => {
    const f = fixture();
    jest.mocked(readPageDiscovery).mockReset().mockResolvedValueOnce([]).mockResolvedValue([challenge]);
    await expect(readPageOpenLibrary(document, f.angular, 'account', query)).resolves.toEqual({
        success: true,
        items: [{ id: 'photo' }],
    });
    expect(readPageDiscovery).toHaveBeenCalledWith(document, f.angular, 'account', 'upcoming');
    expect(await readPageOpenLibrary(document, f.angular, 'account', { ...query, usage: 'swap' })).toBeNull();
    expect(await readPageOpenLibrary(document, f.angular, 'account', { ...query, member_id: 'other' })).toBeNull();
    expect(await readPageOpenLibrary(document, f.angular, '', query)).toBeNull();
});

test('rejects missing challenges and account changes during a read', async () => {
    const f = fixture();
    jest.mocked(readPageDiscovery).mockReset().mockResolvedValue([]);
    expect(await readPageOpenLibrary(document, f.angular, 'account', query)).toBeNull();
    expect(f.getPhotosPrivate).not.toHaveBeenCalled();
    jest.mocked(readPageDiscovery).mockResolvedValue([challenge]);
    f.getPhotosPrivate.mockImplementationOnce(async () => {
        f.member.id = 'other';
        return { success: true, items: [] };
    });
    expect(await readPageOpenLibrary(document, f.angular, 'account', query)).toBeNull();
});

test('rejects missing page services and catches site failures', async () => {
    const f = fixture();
    document.body.innerHTML = '';
    expect(await readPageOpenLibrary(document, f.angular, 'account', query)).toBeNull();
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    jest.mocked(readPageDiscovery).mockReset().mockResolvedValue([challenge]);
    const angular: SiteAngular = {
        element: (row) => {
            const element = f.angular.element(row);
            return {
                ...element,
                injector: () => ({ get: (name) => (name === 'PhotosManager' ? null : element.injector()?.get(name)) }),
            };
        },
    };
    expect(await readPageOpenLibrary(document, angular, 'account', query)).toBeNull();
    jest.mocked(readPageDiscovery).mockRejectedValueOnce(new Error('offline'));
    expect(await readPageOpenLibrary(document, f.angular, 'account', query)).toBeNull();
});
