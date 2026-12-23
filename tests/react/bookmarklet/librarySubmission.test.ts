import { dispatchPageSubmission, submitPagePickedPhotos } from '../../../src/ts/shells/bookmarklet/bridge/library';
import { preparePageLibraryAction } from '../../../src/ts/shells/bookmarklet/pageLibrary';
import type { PageChallenge, SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import type { MutationLease, MutationRequest } from '../../../src/ts/shells/bookmarklet/run/dispatcher';

jest.mock('../../../src/ts/shells/bookmarklet/pageLibrary', () => ({
    __esModule: true,
    preparePageLibraryAction: jest.fn(),
    readPageLibrary: jest.fn(),
}));
const prepare = jest.mocked(preparePageLibraryAction);
const target = { id: 'challenge', row: {} } as PageChallenge;
const deps = {
    doc: document,
    angular: {} as SiteAngular,
    accountId: 'account',
    findChallenge: () => target,
};

beforeEach(() => prepare.mockReset());

test.each(['confirmed', 'refused', 'uncertain'] as const)(
    'classifies a scheduled submission outcome: %s',
    async (outcome) => {
        const execute = jest.fn().mockResolvedValue(outcome);
        prepare.mockReturnValue(execute);
        const unclear = jest.fn();
        const lease: MutationLease = {
            ownsAccount: () => true,
            async dispatch<T>(request: MutationRequest<T>) {
                expect(request.source).toBe('scheduled');
                expect(request.irreversible).toBe(true);
                expect(await request.validate('account', request.target)).toBe(true);
                return request.execute(request.target);
            },
        };
        const result = await dispatchPageSubmission(deps, lease, 'challenge', ['photo'], { onUnclear: unclear });
        if (outcome === 'uncertain') {
            expect(result).toEqual({ ok: false, raw: null, unclear: true });
            expect(unclear).toHaveBeenCalledTimes(1);
        } else {
            expect(result).toEqual({ ok: outcome === 'confirmed', raw: { success: outcome === 'confirmed' } });
            expect(unclear).not.toHaveBeenCalled();
        }
        expect(execute).toHaveBeenCalledTimes(1);
    },
);

test('requires confirmation and validates cancellation and the current row', async () => {
    prepare.mockReturnValue(jest.fn().mockResolvedValue('confirmed'));
    const confirm = jest.fn().mockReturnValue(false);
    const lease: MutationLease = {
        ownsAccount: () => true,
        async dispatch<T>(request: MutationRequest<T>) {
            if (request.source !== 'manual') throw new Error('Expected manual request');
            expect(await request.confirm('account', request.action, request.target)).toBe(false);
            expect(await request.validate('account', request.target)).toBe(false);
            return 'blocked';
        },
    };
    expect(
        await dispatchPageSubmission(deps, lease, 'challenge', ['photo'], { confirm, cancelled: () => true }),
    ).toEqual({ ok: false, raw: { success: false } });
    expect(confirm).toHaveBeenCalledWith(target, 1);
});

test('reports unavailable leases and missing submission targets', async () => {
    const unclear = jest.fn();
    const lease: MutationLease = { ownsAccount: () => false, dispatch: async () => 'unavailable' };
    prepare.mockReturnValue(jest.fn().mockResolvedValue('confirmed'));
    expect(await dispatchPageSubmission(deps, lease, 'challenge', ['photo'], { onUnclear: unclear })).toEqual({
        ok: false,
        raw: null,
        unclear: true,
    });
    expect(unclear).toHaveBeenCalledTimes(1);
    expect(await dispatchPageSubmission({ ...deps, findChallenge: () => null }, lease, 'challenge', ['photo'])).toEqual(
        { ok: false, raw: null },
    );
    prepare.mockReturnValue(null);
    expect(await dispatchPageSubmission(deps, lease, 'challenge', ['photo'])).toEqual({ ok: false, raw: null });
});

test('rejects invalid picks and missing targets before dispatch', async () => {
    const dispatch = jest.fn();
    const lease: MutationLease = {
        ownsAccount: () => true,
        dispatch: async () => {
            dispatch();
            return 'blocked';
        },
    };
    expect(await submitPagePickedPhotos(deps, lease, () => true, 'challenge', [])).toEqual({
        success: false,
        error: 'invalid-args',
    });
    expect(
        await submitPagePickedPhotos({ ...deps, findChallenge: () => null }, lease, () => true, 'challenge', ['photo']),
    ).toEqual({ success: false, error: 'not-available' });
    expect(dispatch).not.toHaveBeenCalled();
});

test.each([
    ['confirmed', { success: true, submitted: 1 }],
    ['refused', { success: false, submitted: 0, error: 'submit-rejected' }],
    ['uncertain', { success: false, submitted: 0, error: 'submit-unclear' }],
] as const)('submits picked photos and maps %s', async (outcome, expected) => {
    const challenge = { ...target, max_photo_submits: 1 };
    const pickedDeps = { ...deps, findChallenge: () => challenge };
    prepare.mockReturnValue(jest.fn().mockResolvedValue(outcome));
    const lease: MutationLease = {
        ownsAccount: () => true,
        async dispatch<T>(request: MutationRequest<T>) {
            if (request.source !== 'manual') throw new Error('Expected manual request');
            expect(await request.confirm('account', request.action, request.target)).toBe(true);
            expect(await request.validate('account', request.target)).toBe(true);
            return request.execute(request.target);
        },
    };
    expect(await submitPagePickedPhotos(pickedDeps, lease, () => true, 'challenge', ['photo'])).toEqual(expected);
});

test('reports a blocked or unclear picked-photo dispatch', async () => {
    prepare.mockReturnValue(jest.fn().mockResolvedValue('confirmed'));
    const lease: MutationLease = { ownsAccount: () => true, dispatch: async () => 'uncertain' };
    expect(await submitPagePickedPhotos(deps, lease, () => true, 'challenge', ['photo'])).toEqual({
        success: false,
        submitted: 0,
        error: 'submit-unclear',
    });
    lease.dispatch = async () => 'blocked';
    expect(await submitPagePickedPhotos(deps, lease, () => true, 'challenge', ['photo'])).toEqual({
        success: false,
        error: 'not-available',
    });
});

test('rejects picked submissions when preparation fails or the row changes', async () => {
    const lease: MutationLease = {
        ownsAccount: () => true,
        async dispatch<T>(request: MutationRequest<T>) {
            return request.execute(request.target);
        },
    };
    prepare.mockReturnValueOnce(null);
    expect(await submitPagePickedPhotos(deps, lease, () => true, 'challenge', ['photo'])).toEqual({
        success: false,
        error: 'not-available',
    });
    prepare.mockReturnValueOnce(jest.fn().mockResolvedValue('confirmed'));
    let calls = 0;
    const changed = { ...deps, findChallenge: () => (++calls === 1 ? target : null) };
    expect(await submitPagePickedPhotos(changed, lease, () => true, 'challenge', ['photo'])).toEqual({
        success: false,
        error: 'not-available',
    });
});
