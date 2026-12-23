/** @jest-environment @happy-dom/jest-environment */
import {
    createPageCurrencyStrategy,
    dispatchPageCurrencyAction,
} from '../../src/ts/shells/bookmarklet/bridge/currency';
import { listPageChallenges, readPageAccount } from '../../src/ts/shells/bookmarklet/pageAdapter';
import { preparePageCurrencyAction } from '../../src/ts/shells/bookmarklet/pageCurrencyActions';
import { preparePageLibraryAction } from '../../src/ts/shells/bookmarklet/pageLibrary';
import * as currency from '../../src/ts/core/services/currencyActions';
import * as settings from '../../src/ts/core/settings';
import type { PageChallenge, SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';
import type { MutationLease } from '../../src/ts/shells/bookmarklet/run/dispatcher';

jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({
    __esModule: true,
    listPageChallenges: jest.fn(),
    readPageAccount: jest.fn(),
}));
jest.mock('../../src/ts/shells/bookmarklet/pageCurrencyActions', () => ({
    __esModule: true,
    preparePageCurrencyAction: jest.fn(),
}));
jest.mock('../../src/ts/shells/bookmarklet/pageLibrary', () => ({
    __esModule: true,
    preparePageLibraryAction: jest.fn(),
}));
jest.mock('../../src/ts/shells/bookmarklet/pageLibraryStrategy', () => ({
    __esModule: true,
    createPageLibraryStrategy: () => ({}),
}));
jest.mock('../../src/ts/shells/bookmarklet/pageBankroll', () => ({ __esModule: true, readPageBankroll: jest.fn() }));
jest.mock('../../src/ts/core/settings', () => ({ __esModule: true, scenarioSubjectAvailable: jest.fn(() => true) }));
jest.mock('../../src/ts/core/logger', () => ({ __esModule: true }));
jest.mock('../../src/ts/core/services/currencyActions', () => ({
    __esModule: true,
    withSpendLock: jest.fn(async <T>(run: () => Promise<T>) => ({ busy: false, value: await run() })),
    fillExposure: jest.fn(),
    unlockBoostWithKey: jest.fn(),
}));

const angular = {} as SiteAngular;
const target = { id: 'challenge' } as PageChallenge;
const lease: MutationLease = {
    ownsAccount: () => true,
    dispatch: async (request) => {
        if (request.source === 'manual' && !(await request.confirm('account', request.action, request.target)))
            return 'blocked';
        if (!(await request.validate('account', request.target))) return 'blocked';
        return request.execute(request.target);
    },
};

beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(readPageAccount).mockReturnValue('account');
    jest.mocked(listPageChallenges).mockReturnValue([target]);
    jest.mocked(settings.scenarioSubjectAvailable).mockReturnValue(true);
});

test('adapts page actions and enforces the bound member for fills', async () => {
    jest.mocked(preparePageCurrencyAction).mockReturnValue(async () => 'confirmed');
    jest.mocked(preparePageLibraryAction).mockReturnValue(async () => 'refused');
    const strategy = createPageCurrencyStrategy(document, angular, 'account');
    await expect(strategy.getActiveChallenges('token')).resolves.toEqual({ challenges: [target], pruneUnsafe: true });
    await expect(strategy.keyUnlock('challenge', 'token')).resolves.toEqual({
        ok: true,
        raw: { success: true },
        unclear: false,
    });
    await expect(strategy.exposureAutofill('challenge', 'other', 'token')).resolves.toEqual({
        ok: false,
        raw: null,
        unclear: false,
    });
    await expect(strategy.swapPhoto('challenge', 'old', 'new', 'token')).resolves.toEqual({
        ok: false,
        raw: { success: false },
        unclear: false,
    });
    expect(preparePageLibraryAction).toHaveBeenCalledWith(document, angular, 'account', target, {
        kind: 'swap',
        oldPhotoId: 'old',
        newPhotoId: 'new',
    });
    jest.mocked(listPageChallenges).mockReturnValue(null);
    await expect(strategy.getActiveChallenges('token')).resolves.toEqual({ challenges: [], fetchFailed: true });
});

test.each(['fill', 'key'] as const)('dispatches confirmed manual %s actions', async (action) => {
    jest.mocked(currency.fillExposure).mockResolvedValue({ ok: true, outcome: 'ok' });
    jest.mocked(currency.unlockBoostWithKey).mockResolvedValue({ ok: true, outcome: 'ok' });
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 'challenge', action, true),
    ).resolves.toEqual({ success: true, outcome: 'ok' });
    expect(action === 'fill' ? currency.fillExposure : currency.unlockBoostWithKey).toHaveBeenCalledTimes(1);
});

test('returns unclear and refuses unavailable subjects or changed accounts', async () => {
    jest.mocked(currency.fillExposure).mockResolvedValue({ ok: false, outcome: 'unclear' });
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 'challenge', 'fill', true),
    ).resolves.toMatchObject({ success: false, outcome: 'unclear' });
    jest.mocked(settings.scenarioSubjectAvailable).mockReturnValue(false);
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 'challenge', 'fill', true),
    ).resolves.toMatchObject({ outcome: 'not-available' });
    jest.mocked(settings.scenarioSubjectAvailable).mockReturnValue(true);
    jest.mocked(readPageAccount).mockReturnValue('other');
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 'challenge', 'fill', true),
    ).resolves.toMatchObject({ outcome: 'api-failed' });
});

test('reports busy locks, blocked spends, and missing challenges', async () => {
    jest.mocked(currency.withSpendLock).mockResolvedValueOnce({ busy: true });
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 'challenge', 'fill', true),
    ).resolves.toMatchObject({ outcome: 'busy' });
    jest.mocked(currency.fillExposure).mockResolvedValueOnce({ ok: false, outcome: 'no-balance' });
    await expect(
        dispatchPageCurrencyAction(lease, document, angular, 'account', 'challenge', 'fill', true),
    ).resolves.toMatchObject({ outcome: 'no-balance' });
    const strategy = createPageCurrencyStrategy(document, angular, 'account');
    jest.mocked(preparePageCurrencyAction).mockReturnValue(async () => 'confirmed');
    await expect(strategy.exposureAutofill('challenge', 'account', 'token')).resolves.toMatchObject({ ok: true });
    jest.mocked(listPageChallenges).mockReturnValue(null);
    await expect(strategy.keyUnlock('missing', 'token')).resolves.toMatchObject({ ok: false });
});
