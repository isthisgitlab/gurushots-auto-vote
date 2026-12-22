/** @jest-environment @happy-dom/jest-environment */
import { webcrypto } from 'node:crypto';
import { createStandaloneRuntime } from '../../src/ts/shells/bookmarklet/run/runtime';
import type { PageChallenge, SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';

const mockNow = 100000;
const mockChallenge: PageChallenge = {
    id: 'fixture',
    title: 'Fixture',
    type: 'regular',
    start_time: 1,
    close_time: mockNow + 3700,
    entries: 1,
    players: 1,
    member: { ranking: { exposure: { exposure_factor: 30 } } },
    row: document.createElement('div'),
    controller: {},
};

jest.mock('../../src/ts/shells/bookmarklet/run/platform', () => ({ installBookmarkletPlatform: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({
    readPageAccount: jest.fn(() => 'account-fixture'),
    listPageChallenges: jest.fn(() => [mockChallenge]),
    pageVerificationOrObstruction: jest.fn(() => false),
    submitPageBallot: jest.fn(),
}));
jest.mock('../../src/ts/shells/bookmarklet/run/page', () => ({
    createPagePass: jest.fn(() => ({ challenges: async () => ({ challenges: [mockChallenge] }) })),
}));
jest.mock('../../src/ts/shells/bookmarklet/run/pass', () => ({ runSharedPass: jest.fn(async () => undefined) }));
jest.mock('../../src/ts/core/settings', () => ({
    loadSettings: jest.fn(() => ({ app: { checkFrequencyMin: 3, checkFrequencyMax: 3 } })),
    getSettingsRecovery: jest.fn(() => null),
    getEffectiveSetting: jest.fn((key: string) => {
        if (key === 'useFinalWindowExposure') return true;
        if (key === 'voteBeforeFinalWindow') return false;
        if (key === 'finalWindowDuration') return 3600;
        return 5;
    }),
    getGlobalDefault: jest.fn(() => 5),
    setGlobalDefault: jest.fn(() => true),
    setChallengeOverride: jest.fn(() => true),
}));

test('the standalone recursive timeout lands on the ordinary final-window boundary', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(mockNow * 1000);
    Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: {
            request: async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
                callback({ name: 'fixture', mode: 'exclusive' }),
        },
    });
    const timer = jest.spyOn(window, 'setTimeout');
    const angular: SiteAngular = { element: () => ({ controller: () => null, injector: () => undefined }) };
    try {
        const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
        expect(runtime).not.toBeNull();
        if (!runtime) return;
        const run = runtime.controller.start();
        await jest.advanceTimersByTimeAsync(0);
        expect(timer).toHaveBeenCalledWith(expect.any(Function), 100000);
        runtime.controller.stop();
        await run;
        await runtime.controller.dispose();
    } finally {
        timer.mockRestore();
        jest.useRealTimers();
    }
});
