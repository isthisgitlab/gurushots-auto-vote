/** @jest-environment @happy-dom/jest-environment */
import { webcrypto } from 'node:crypto';
import { createStandaloneRuntime } from '../../src/ts/shells/bookmarklet/run/runtime';
import * as adapter from '../../src/ts/shells/bookmarklet/pageAdapter';
import * as settings from '../../src/ts/core/settings';
import * as pass from '../../src/ts/shells/bookmarklet/run/pass';
import * as scheduler from '../../src/ts/core/scheduling/thresholdWindow';
import { installBookmarkletPlatform } from '../../src/ts/shells/bookmarklet/run/platform';
import { invalid } from '../helpers/invalid';
import type { SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';

jest.mock('../../src/ts/shells/bookmarklet/run/platform', () => ({ installBookmarkletPlatform: jest.fn() }));
jest.mock('../../src/ts/shells/bookmarklet/run/pass', () => ({ runSharedPass: jest.fn() }));
jest.mock('../../src/ts/core/scheduling/thresholdWindow', () => ({ computeNextCycleDelayMs: jest.fn() }));
jest.mock('../../src/ts/core/scheduling/randomDelay', () => ({
    getRandomCheckFrequencyMs: () => 100,
    MIN_CYCLE_GAP_MS: 1,
}));
jest.mock('../../src/ts/shells/bookmarklet/pageAdapter', () => ({
    readPageAccount: jest.fn(() => 'account-fixture'),
    listPageChallenges: jest.fn(() => []),
    pageVerificationOrObstruction: jest.fn(() => false),
    submitPageBallot: jest.fn(),
}));
jest.mock('../../src/ts/core/settings', () => ({
    loadSettings: jest.fn(() => ({ app: {} })),
    getSettingsRecovery: jest.fn(() => null),
    getEffectiveSetting: jest.fn((key: string) => (key.startsWith('use') || key.startsWith('vote') ? false : 40)),
    getGlobalDefault: jest.fn(() => 40),
    setGlobalDefault: jest.fn(() => true),
    setChallengeOverride: jest.fn(() => true),
}));

const angular: SiteAngular = { element: () => ({ controller: () => null, injector: () => undefined }) };

beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValue([]);
    jest.mocked(adapter.pageVerificationOrObstruction).mockReturnValue(false);
    jest.mocked(settings.loadSettings).mockReturnValue(invalid({ app: {} }));
    jest.mocked(settings.getSettingsRecovery).mockReturnValue(null);
    jest.mocked(settings.getEffectiveSetting).mockImplementation(
        invalid((key: string) => (key.startsWith('use') || key.startsWith('vote') ? false : 40)),
    );
    jest.mocked(settings.getGlobalDefault).mockReturnValue(invalid(40));
    jest.mocked(settings.setGlobalDefault).mockReturnValue(true);
    jest.mocked(settings.setChallengeOverride).mockReturnValue(true);
    jest.mocked(pass.runSharedPass).mockResolvedValue('unavailable');
    jest.mocked(scheduler.computeNextCycleDelayMs).mockResolvedValue(invalid({ delayMs: 100 }));
    Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: {
            request: async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
                callback({ name: 'fixture', mode: 'exclusive' }),
        },
    });
    localStorage.clear();
});

test('exposes validated global settings and refuses writes after an account change', async () => {
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    expect(runtime.settings()).toEqual({ exposure: 40, exposureTarget: 40 });
    expect(runtime.setSetting('exposure', 50)).toBe(true);
    expect(settings.setGlobalDefault).toHaveBeenCalledWith('exposure', 50);
    jest.mocked(adapter.readPageAccount).mockReturnValue(null);
    expect(runtime.setSetting('exposure', 60)).toBe(false);
    await runtime.controller.dispose();
});

test('refuses startup when the page has no account', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue(null);
    expect(await createStandaloneRuntime({ win: window, doc: document, angular })).toBeNull();
});

test('reuses the existing runtime on duplicate startup', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    const first = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(first).not.toBeNull();
    const second = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(second).toBe(first);
    await first?.controller.dispose();
});

test('refuses startup when the account changes during discovery', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValueOnce('account-fixture').mockReturnValueOnce('other-fixture');
    expect(await createStandaloneRuntime({ win: window, doc: document, angular })).toBeNull();
});

test('rejects a challenge setting outside the discovered scope', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    expect(runtime?.setSetting('exposure', 50, 'unknown-fixture')).toBe(false);
    await runtime?.controller.dispose();
});

test('holds the account lock during a pass and refuses setting changes while running', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    let finish: (value: 'unavailable') => void = () => {};
    let started: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
        started = resolve;
    });
    jest.mocked(pass.runSharedPass).mockImplementation(async () => {
        started();
        return new Promise((resolve) => {
            finish = resolve;
        });
    });
    const request = jest.fn(async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
        callback({ name: 'fixture', mode: 'exclusive' }),
    );
    Object.defineProperty(window.navigator, 'locks', { configurable: true, value: { request } });
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    const running = runtime.controller.start();
    await entered;
    expect(runtime.controller.status()).toBe('running');
    expect(runtime.setSetting('exposure', 50)).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).not.toContain('account-fixture');
    finish('unavailable');
    await running;
    expect(runtime.controller.status()).toBe('unavailable');
    await runtime.controller.dispose();
});

test('exposes limits and challenge settings for the discovered page', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValueOnce([invalid({ id: 'challenge-fixture' })]);
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    expect(runtime.limits().exposure).toEqual([40]);
    expect(runtime.setSetting('exposure', 60, 'challenge-fixture')).toBe(true);
    expect(settings.setChallengeOverride).toHaveBeenCalledWith('exposure', 'challenge-fixture', 60);
    expect(runtime.controls((limits) => String(limits.exposure[0])).limits()).toBe('40');
    await runtime.controller.dispose();
});

test('refuses startup when page challenges cannot be read', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValueOnce(null);
    expect(await createStandaloneRuntime({ win: window, doc: document, angular })).toBeNull();
});

test('refuses startup if platform storage is unavailable', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(installBookmarkletPlatform).mockImplementationOnce(() => {
        throw new Error('denied');
    });
    expect(await createStandaloneRuntime({ win: window, doc: document, angular })).toBeNull();
});

test('refuses startup when settings recovery blocks access', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(settings.getSettingsRecovery).mockReturnValueOnce(invalid({ blocking: true }));
    expect(await createStandaloneRuntime({ win: window, doc: document, angular })).toBeNull();
});

test('stops a running pass when the page account changes', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    let started: () => void = () => {};
    const entered = new Promise<void>((resolve) => {
        started = resolve;
    });
    jest.mocked(pass.runSharedPass).mockImplementation(async (_page, signal) => {
        started();
        return new Promise((resolve) => signal.addEventListener('abort', () => resolve(undefined), { once: true }));
    });
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    jest.useFakeTimers();
    try {
        const running = runtime.controller.start();
        await entered;
        await jest.advanceTimersByTimeAsync(500);
        expect(runtime.controller.status()).toBe('running');
        jest.mocked(adapter.readPageAccount).mockReturnValue('other-fixture');
        await jest.advanceTimersByTimeAsync(500);
        await running;
        expect(runtime.controller.status()).toBe('idle');
    } finally {
        await runtime.controller.dispose();
        jest.useRealTimers();
    }
});

test('stops before scheduling if the page becomes unavailable after a pass', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValueOnce([]).mockReturnValueOnce(null);
    jest.mocked(pass.runSharedPass).mockResolvedValueOnce(undefined);
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    await runtime.controller.start();
    expect(runtime.controller.status()).toBe('unavailable');
    await runtime.controller.dispose();
});

test('stops when a challenge read fails during a pass', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValueOnce([]).mockReturnValueOnce(null);
    jest.mocked(pass.runSharedPass).mockImplementationOnce(async (page) => {
        expect((await page.challenges()).fetchFailed).toBe(true);
        return 'unavailable';
    });
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    await runtime.controller.start();
    expect(runtime.controller.status()).toBe('unavailable');
    await runtime.controller.dispose();
});

test.each([
    ['join', ['first-fixture'], ['first-fixture', 'second-fixture']],
    ['expiry', ['first-fixture', 'second-fixture'], ['second-fixture']],
])('refreshes challenge scopes after a %s during a run', async (_change, initial, updated) => {
    const roster = (ids: string[]) => ids.map((id) => invalid<adapter.PageChallenge>({ id }));
    jest.mocked(adapter.listPageChallenges).mockReturnValueOnce(roster(initial)).mockReturnValue(roster(updated));
    jest.mocked(settings.getEffectiveSetting).mockImplementation(
        invalid((_key: string, id: string | null) => (id === 'first-fixture' ? 10 : 20)),
    );
    let scheduled: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
        scheduled = resolve;
    });
    jest.mocked(scheduler.computeNextCycleDelayMs).mockImplementationOnce(async (challenges) => {
        expect(challenges.map((challenge) => challenge.id)).toEqual(updated);
        scheduled();
        return invalid({ delayMs: 100 });
    });
    jest.mocked(pass.runSharedPass)
        .mockImplementationOnce(async (page) => {
            expect((await page.challenges()).challenges.map((challenge) => challenge.id)).toEqual(updated);
            return undefined;
        })
        .mockImplementationOnce(async (page) => {
            expect((await page.challenges()).challenges.map((challenge) => challenge.id)).toEqual(updated);
            return 'unavailable';
        });
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    jest.useFakeTimers();
    try {
        const running = runtime.controller.start();
        await ready;
        expect(runtime.limits().exposure).toEqual(updated.map((id) => (id === 'first-fixture' ? 10 : 20)));
        const scopes = jest.mocked(installBookmarkletPlatform).mock.calls[0][1].challenges;
        expect([...scopes.keys()]).toEqual(updated);
        for (const [id, scope] of scopes) {
            expect(scope).toMatch(/^[A-Za-z0-9_-]{43}$/);
            expect(scope).not.toContain(id);
        }
        await jest.advanceTimersByTimeAsync(100);
        await running;
        expect(pass.runSharedPass).toHaveBeenCalledTimes(2);
        expect(runtime.setSetting('exposure', 60, 'first-fixture')).toBe(updated.includes('first-fixture'));
        expect(runtime.setSetting('exposure', 60, 'second-fixture')).toBe(true);
    } finally {
        await runtime.controller.dispose();
        jest.useRealTimers();
    }
});

test('schedules another pass after a successful pass', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValue([]);
    let scheduled: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
        scheduled = resolve;
    });
    jest.mocked(scheduler.computeNextCycleDelayMs).mockImplementation(async (_challenges, _now, options) => {
        options.resolveThreshold('missing-fixture');
        options.resolveFinalWindowTopUp?.('missing-fixture');
        scheduled();
        return invalid({ delayMs: 100 });
    });
    jest.mocked(pass.runSharedPass).mockResolvedValueOnce(undefined).mockResolvedValueOnce('unavailable');
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    jest.useFakeTimers();
    try {
        const running = runtime.controller.start();
        await ready;
        await jest.advanceTimersByTimeAsync(100);
        await running;
        expect(runtime.controller.status()).toBe('unavailable');
    } finally {
        await runtime.controller.dispose();
        jest.useRealTimers();
    }
});

test('cancels the timer if stopped while calculating the next delay', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.listPageChallenges).mockReturnValue([]);
    let scheduled: () => void = () => {};
    let finish: (value: Awaited<ReturnType<typeof scheduler.computeNextCycleDelayMs>>) => void = () => {};
    const ready = new Promise<void>((resolve) => {
        scheduled = resolve;
    });
    jest.mocked(scheduler.computeNextCycleDelayMs).mockImplementationOnce(async () => {
        scheduled();
        return new Promise((resolve) => {
            finish = resolve;
        });
    });
    jest.mocked(pass.runSharedPass).mockResolvedValueOnce(undefined);
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    const running = runtime.controller.start();
    await ready;
    runtime.controller.stop();
    finish(invalid({ delayMs: 10000 }));
    await running;
    expect(runtime.controller.status()).toBe('idle');
    await runtime.controller.dispose();
});

test.each([false, true])('handles a %s ballot through the locked submit adapter', async (hasBallot) => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    jest.mocked(adapter.submitPageBallot).mockImplementation(async (_doc, _angular, _ballot, _ids, verify) => {
        expect(verify()).toBe(false);
        return 'confirmed';
    });
    const ballot = hasBallot
        ? invalid<import('../../src/ts/shells/bookmarklet/pageAdapter').PageBallot>({ modal: document.body })
        : null;
    let outcome: string | undefined;
    jest.mocked(pass.runSharedPass).mockImplementationOnce(async (_page, _signal, submit) => {
        outcome = await submit(ballot, ['photo-fixture']);
        return 'unavailable';
    });
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    await runtime.controller.start();
    expect(outcome).toBe(hasBallot ? 'confirmed' : 'blocked');
    if (hasBallot) expect(adapter.submitPageBallot).toHaveBeenCalled();
    await runtime.controller.dispose();
});

test.each([null, 'other-fixture'])('refuses to start after the page account changes to %s', async (next) => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    if (!runtime) return;
    jest.mocked(adapter.readPageAccount).mockReturnValue(next);
    await runtime.controller.start();
    expect(runtime.controller.status()).toBe('unavailable');
    await runtime.controller.dispose();
});

test('allows startup to be retried after hashing fails', async () => {
    jest.mocked(adapter.readPageAccount).mockReturnValue('account-fixture');
    Object.defineProperty(window, 'crypto', {
        configurable: true,
        value: { subtle: { digest: () => Promise.reject(new Error('digest failed')) } },
    });
    await expect(createStandaloneRuntime({ win: window, doc: document, angular })).rejects.toThrow('digest failed');
    Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime).not.toBeNull();
    await runtime?.controller.dispose();
});

test('reads global limits when no challenges exist', async () => {
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    expect(runtime?.limits().exposure).toEqual([40]);
    await runtime?.controller.dispose();
});

test('rejects a challenge refresh if the account changes during discovery', async () => {
    jest.mocked(adapter.listPageChallenges)
        .mockImplementationOnce(() => [])
        .mockImplementationOnce(() => {
            jest.mocked(adapter.readPageAccount).mockReturnValue('different');
            return [];
        });
    jest.mocked(pass.runSharedPass).mockImplementation(async (page) => {
        expect(await page.challenges()).toEqual({ challenges: [], fetchFailed: true });
        return 'unavailable';
    });
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    await runtime?.controller.start();
    await runtime?.controller.dispose();
});

test('rejects a challenge refresh if the run stops during discovery', async () => {
    const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
    jest.mocked(adapter.listPageChallenges).mockImplementationOnce(() => {
        runtime?.controller.stop();
        return [];
    });
    jest.mocked(pass.runSharedPass).mockImplementation(async (page) => {
        expect(await page.challenges()).toEqual({ challenges: [], fetchFailed: true });
        return 'unavailable';
    });
    await runtime?.controller.start();
    await runtime?.controller.dispose();
});
