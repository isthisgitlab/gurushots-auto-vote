/** @jest-environment @happy-dom/jest-environment */
import { webcrypto } from 'node:crypto';
import { invalid } from '../helpers/invalid';
import { installedPlatform, installPlatform, resetPlatformForTests } from '../../src/ts/core/platform/port';
import { installBookmarkletPlatform } from '../../src/ts/shells/bookmarklet/run/platform';
import { createStandaloneRuntime } from '../../src/ts/shells/bookmarklet/run/runtime';
import type { SiteAngular } from '../../src/ts/shells/bookmarklet/pageAdapter';
import { DROPPED_SAVES } from '../helpers/droppedSaves';

const slot = Symbol.for('gurushots.bookmarklet.platform');

test('manual photo actions confirm and revalidate the account under the lease', async () => {
    const previous = installedPlatform();
    resetPlatformForTests();
    Reflect.deleteProperty(globalThis, slot);
    localStorage.clear();
    Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: {
            request: async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
                callback({ name: 'fixture', mode: 'exclusive' }),
        },
    });
    document.body.innerHTML = '<ng1-challenges-joined><challenges-item></challenges-item></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const photo = { id: 'photo' };
    const challenge = {
        id: 'challenge',
        title: 'Title',
        type: 'flash',
        start_time: new Date(Date.now() - 60000),
        close_time: new Date(Date.now() + 60000),
        entries: 1,
        max_photo_submits: 2,
        swap_enable: true,
        players: 2,
        member: {
            ranking: { exposure: { exposure_factor: 50 }, entries: [photo] },
            turbo: { state: 'AVAILABLE', mode: 'classic' },
        },
    };
    const boostPhoto = jest.fn().mockResolvedValue({ success: true });
    const submitToChallenge = jest.fn().mockResolvedValue({ success: true });
    const swap = jest.fn().mockResolvedValue({ success: true });
    const setChallengeTurbo = jest.fn().mockResolvedValue({ success: true });
    const claimResources = jest.fn(async () => null);
    let turboWon = false;
    const request = jest.fn(({ endPoint }: { endPoint: string }) => ({
        subscribe: (observer: { next(value: unknown): void }) => {
            const replies: Record<string, object> = {
                get_challenge_turbo: {
                    success: true,
                    images: [{ first_image: { id: 'left' }, second_image: { id: 'right' }, is_success: null }],
                },
                submit_challenge_turbo_selection: { success: true, is_successful_selection: true, state: 'WON' },
                get_member_challenges: { success: true, items: [] },
                get_my_active_challenges: {
                    success: true,
                    challenges: [
                        {
                            ...challenge,
                            start_time: challenge.start_time.getTime() / 1000,
                            close_time: challenge.close_time.getTime() / 1000,
                            member: {
                                ...challenge.member,
                                turbo: {
                                    ...challenge.member.turbo,
                                    state: turboWon ? 'WON' : challenge.member.turbo.state,
                                },
                            },
                        },
                    ],
                },
                get_my_completed_challenges: {
                    success: true,
                    completed_challenges: ['closed-first', 'closed-second'].map((id) => ({
                        id,
                        member: { rewards_by_section: { claim_state: 'CLAIM' } },
                    })),
                },
                get_my_missions: { success: true, list: [] },
            };
            if (endPoint === 'submit_challenge_turbo_selection') turboWon = true;
            observer.next(replies[endPoint]);
            return { unsubscribe: () => {} };
        },
    }));
    const unsubscribe = jest.fn();
    const getBankroll = jest.fn(() => ({
        subscribe: (observer: { next(value: unknown): void }) => {
            observer.next({
                success: true,
                bankroll: {
                    challenges: [
                        { type: 'COINS', amount: 12 },
                        { type: 'SWAPS', amount: 2 },
                    ],
                },
            });
            return { unsubscribe };
        },
    }));
    const controller = { challenge };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({
                get: (name) => {
                    if (name === 'MemberService') return { getCurrentMember: () => member };
                    if (name === 'challengeService') return { boostPhoto, submitToChallenge, swap };
                    if (name === 'BankrollService') return { getBankroll };
                    if (name === 'NgChallengesService') return { setChallengeTurbo, requestService: { request } };
                    if (name === 'RestManager') return { claimResources };
                    return null;
                },
            }),
        }),
    };
    const originalConfirm = Object.getOwnPropertyDescriptor(window, 'confirm');
    const confirm = jest.fn<boolean, [message?: string]>();
    Object.defineProperty(window, 'confirm', { configurable: true, value: confirm });
    try {
        await jest.isolateModulesAsync(async () => {
            const { createBookmarkletAppRuntime } = await import('../../src/ts/shells/bookmarklet/appRuntime');
            const runtime = await createBookmarkletAppRuntime({ win: window, doc: document, angular });
            if (!runtime) throw new Error('Expected runtime');
            try {
                await expect(runtime.api.getBankroll()).resolves.toEqual({
                    success: true,
                    keys: 0,
                    swaps: 2,
                    fills: 0,
                    coins: 12,
                });
                expect(unsubscribe).toHaveBeenCalledTimes(1);
                await expect(runtime.api.getScenarios()).resolves.toMatchObject({ success: true });
                await expect(runtime.api.getScenarioCapabilities()).resolves.toMatchObject({ success: true });
                await expect(runtime.api.listSimulationSubjects('active')).resolves.toMatchObject({
                    success: true,
                    readable: true,
                    subjects: [{ id: 'challenge', label: 'Title' }],
                });
                challenge.id = 'new-challenge';
                await expect(runtime.api.getActiveChallenges()).resolves.toMatchObject({
                    challenges: [{ id: 'new-challenge' }],
                });
                await expect(runtime.api.setChallengeOverride('exposure', 'new-challenge', 72)).resolves.toBe(true);
                await expect(runtime.api.getEffectiveSetting('exposure', 'new-challenge')).resolves.toBe(72);
                challenge.id = 'challenge';
                await runtime.api.getActiveChallenges();
                await expect(runtime.api.submitPickedPhotos('challenge', ['new', 'new'])).resolves.toMatchObject({
                    success: false,
                    error: 'invalid-args',
                });
                confirm.mockReturnValueOnce(false);
                await expect(runtime.api.submitPickedPhotos('challenge', ['new'])).resolves.toMatchObject({
                    success: false,
                });
                confirm.mockReturnValueOnce(true);
                await expect(runtime.api.submitPickedPhotos('challenge', ['new', 'another'])).resolves.toMatchObject({
                    success: false,
                    error: 'not-enough-slots',
                });
                confirm.mockReturnValueOnce(true);
                await expect(runtime.api.submitPickedPhotos('challenge', ['photo'])).resolves.toMatchObject({
                    success: false,
                    error: 'already-entered',
                });
                expect(submitToChallenge).not.toHaveBeenCalled();
                confirm.mockReturnValueOnce(true);
                await expect(runtime.api.submitPickedPhotos('challenge', ['new'])).resolves.toEqual({
                    success: true,
                    submitted: 1,
                });
                expect(submitToChallenge).toHaveBeenCalledTimes(1);
                expect(submitToChallenge).toHaveBeenCalledWith(['new'], 'challenge', 'flash');
                confirm.mockReturnValueOnce(false);
                expect((await runtime.api.applyBoost('challenge', 'photo')).success).toBe(false);
                expect(boostPhoto).not.toHaveBeenCalled();
                confirm.mockReturnValueOnce(true);
                expect((await runtime.api.applyBoost('challenge', 'photo')).success).toBe(true);
                expect(boostPhoto).toHaveBeenCalledTimes(1);
                request.mockClear();
                confirm.mockReturnValueOnce(false);
                await expect(runtime.api.playAutoTurbo('challenge', 'Title')).resolves.toMatchObject({
                    success: false,
                });
                expect(request).not.toHaveBeenCalled();
                await expect(runtime.api.setSetting('mock', true)).resolves.toBe(true);
                confirm.mockReturnValueOnce(true);
                await expect(runtime.api.playAutoTurbo('challenge', 'Title')).resolves.toMatchObject({
                    success: false,
                });
                expect(request.mock.calls.map(([input]) => input.endPoint)).not.toContain(
                    'submit_challenge_turbo_selection',
                );
                request.mockClear();
                await expect(runtime.api.setSetting('mock', false)).resolves.toBe(true);
                confirm.mockReturnValueOnce(true);
                await expect(runtime.api.playAutoTurbo('challenge', 'Title')).resolves.toMatchObject({
                    success: true,
                });
                expect(request.mock.calls.map(([input]) => input.endPoint)).toEqual([
                    'get_challenge_turbo',
                    'submit_challenge_turbo_selection',
                ]);
                expect(challenge.member.turbo.state).toBe('AVAILABLE');
                await expect(runtime.api.getActiveChallenges()).resolves.toMatchObject({
                    challenges: [{ id: 'challenge', member: { turbo: { state: 'WON' } } }],
                });
                await expect(
                    runtime.api.swapEntryPhoto('challenge', 'photo', 'replacement', true),
                ).resolves.toMatchObject({
                    success: false,
                    outcome: 'stale-candidate',
                });
                expect(swap).not.toHaveBeenCalled();
                await expect(runtime.api.previewSwapPhoto('challenge', 'photo', 'replacement')).resolves.toMatchObject({
                    success: true,
                    candidate: { id: 'replacement' },
                });
                await expect(
                    runtime.api.swapEntryPhoto('challenge', 'photo', 'replacement', false),
                ).resolves.toMatchObject({
                    success: false,
                    outcome: 'needs-confirm',
                });
                expect(swap).not.toHaveBeenCalled();
                await expect(
                    runtime.api.swapEntryPhoto('challenge', 'photo', 'replacement', true),
                ).resolves.toMatchObject({
                    success: true,
                });
                expect(swap).toHaveBeenCalledTimes(1);
                expect(swap).toHaveBeenCalledWith('challenge', 'photo', 'replacement');
                const backlog = await runtime.api.getLogBacklog();
                expect(backlog.map(({ message }) => message)).toContain('Action confirmed.');
                expect(JSON.stringify(backlog)).not.toContain('replacement');
                const readsBeforeSwitch = getBankroll.mock.calls.length;
                confirm.mockImplementationOnce(() => {
                    member.id = 'other';
                    return true;
                });
                expect((await runtime.api.applyTurbo('challenge', 'photo')).success).toBe(false);
                expect(setChallengeTurbo).not.toHaveBeenCalled();
                await expect(runtime.api.getBankroll()).resolves.toMatchObject({ success: false });
                expect(getBankroll).toHaveBeenCalledTimes(readsBeforeSwitch);
                member.id = 'account';
                swap.mockResolvedValueOnce(null);
                await runtime.api.previewSwapPhoto('challenge', 'photo', 'replacement');
                await expect(
                    runtime.api.swapEntryPhoto('challenge', 'photo', 'replacement', true),
                ).resolves.toMatchObject({
                    success: false,
                    outcome: 'unclear',
                });
                expect(runtime.hasPendingAction()).toBe(true);
                await expect(runtime.api.wipeLocalData()).resolves.toMatchObject({ success: false });
                await expect(runtime.reconcileAction(() => false)).resolves.toBe(false);
                await expect(runtime.reconcileAction(() => true)).resolves.toBe(true);
                expect(runtime.hasPendingAction()).toBe(false);
                await expect(runtime.api.setGlobalDefault('autoClaimPrizes', true)).resolves.toBe(true);
                await expect(runtime.api.runVotingCycle('full')).resolves.toMatchObject({ success: false });
                expect(claimResources).toHaveBeenCalledTimes(1);
                expect(claimResources).toHaveBeenCalledWith('closed-first');
                expect(runtime.hasPendingAction()).toBe(true);
                await expect(runtime.api.runVotingCycle('full')).resolves.toMatchObject({ success: false });
                expect(claimResources).toHaveBeenCalledTimes(1);
                await expect(runtime.reconcileAction(() => true)).resolves.toBe(true);
                localStorage.setItem('gurushots-bookmarklet:store:["separate-account","gs_bookmarklet_logs"]', '[]');
                localStorage.setItem('site-preference', 'keep');
                await expect(runtime.api.wipeLocalData()).resolves.toEqual({ success: true });
                expect(Object.keys(localStorage).sort()).toEqual([
                    'gurushots-bookmarklet:store:["separate-account","gs_bookmarklet_logs"]',
                    'site-preference',
                ]);
            } finally {
                await runtime.dispose();
            }
        });
    } finally {
        if (originalConfirm) Object.defineProperty(window, 'confirm', originalConfirm);
        else Reflect.deleteProperty(window, 'confirm');
        resetPlatformForTests();
        Reflect.deleteProperty(globalThis, slot);
        if (previous) installPlatform(previous);
        localStorage.clear();
        document.body.innerHTML = '';
    }
});

test('a new browser runtime can read and save settings after the old runtime disposes', async () => {
    const previous = installedPlatform();
    resetPlatformForTests();
    Reflect.deleteProperty(globalThis, slot);
    localStorage.clear();
    Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: {
            request: async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
                callback({ name: 'fixture', mode: 'exclusive' }),
        },
    });
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    let account = 'reopen-fixture';
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: () => ({ getCurrentMember: () => ({ logged_in: true, id: account }) }),
            }),
        }),
    };
    try {
        await jest.isolateModulesAsync(async () => {
            const { createBookmarkletAppRuntime } = await import('../../src/ts/shells/bookmarklet/appRuntime');
            const options = { win: window, doc: document, angular };
            const first = await createBookmarkletAppRuntime(options);
            if (!first) throw new Error('Expected the initial browser runtime');
            await expect(first.api.setSetting('language', 'lv')).resolves.toBe(true);
            await expect(first.api.scenarioStopFence({ initialize: true })).resolves.toMatchObject({
                success: true,
                created: true,
            });
            await expect(first.api.getCadenceInputs([])).resolves.toMatchObject({ success: true });
            const ipc = await import('../../src/ts/react/api/ipc');
            const { createAutovoteController } = await import('../../src/ts/core/autovote/controller');
            const { noopBackgroundHost } = await import('../../src/ts/react/contexts/noopBackgroundHost');
            const restoreApi = ipc.installRendererApi(first.api);
            const runCycle = jest.fn(first.api.runVotingCycle);
            const controller = createAutovoteController({
                runVotingCycle: runCycle,
                isAccountReady: async () => first.isAccountReady(),
                getSettings: first.api.getSettings,
                getSetting: first.api.getSetting,
                getEffectiveSetting: first.api.getEffectiveSetting,
                getCadenceInputs: first.api.getCadenceInputs,
                getGlobalDefault: first.api.getGlobalDefault,
                getActiveChallenges: first.api.getActiveChallenges,
                setCancelVoting: first.api.setCancelVoting,
                setSetting: first.api.setSetting,
                getEnvironmentInfo: first.api.getEnvironmentInfo,
                callOrNull: ipc.callOrNull,
                logRendererDebug: async () => {},
                logRendererWarning: async () => {},
                logRendererError: async () => {},
                setTimeout: (callback, ms) => setTimeout(callback, ms),
                clearTimeout: (timer) => clearTimeout(timer),
                background: noopBackgroundHost,
                formatTime: () => 'fixture',
                translate: (key) => key,
                stopFence: ipc.createStopFencePort(),
                notifier: null,
                getOnChallengesRefresh: () => undefined,
            });
            try {
                await controller.start();
                expect(runCycle).toHaveBeenCalledTimes(1);
                expect(controller.getState().cycles).toBe(1);
            } finally {
                controller.dispose();
                restoreApi();
            }
            await first.recordCadenceDelay();
            await expect(first.api.runVotingCycle()).resolves.toMatchObject({ success: true });
            await expect(first.api.runVotingCycle('armed')).resolves.toMatchObject({ success: true });
            await expect(first.api.recordFullStop('fixture-stop', Date.now())).resolves.toMatchObject({
                success: true,
                epoch: 1,
            });
            account = 'different-fixture';
            await expect(first.api.runVotingCycle()).resolves.toMatchObject({ success: false });
            account = 'reopen-fixture';

            await first.dispose();
            expect(first.isAccountReady()).toBe(false);
            await expect(first.api.getSettings()).rejects.toThrow('Bridge is disposed');

            const reopened = await createBookmarkletAppRuntime(options);
            if (!reopened) throw new Error('Expected the reopened browser runtime');
            try {
                expect(reopened).not.toBe(first);
                await expect(reopened.api.scenarioStopFence({ armEpoch: 0 })).resolves.toMatchObject({
                    success: true,
                    armAllowed: false,
                });
                await expect(reopened.api.getSetting('language')).resolves.toBe('lv');
                const backlog = await reopened.api.getLogBacklog();
                expect(backlog).toContainEqual(
                    expect.objectContaining({
                        level: 'WARN',
                        message: 'Voting ran late. Some deadlines may have passed.',
                    }),
                );
                await expect(reopened.api.setSetting('language', 'en')).resolves.toBe(true);
                await expect(reopened.api.getSetting('language')).resolves.toBe('en');
            } finally {
                await reopened.dispose();
            }
        });
    } finally {
        resetPlatformForTests();
        Reflect.deleteProperty(globalThis, slot);
        if (previous) installPlatform(previous);
        localStorage.clear();
        document.body.innerHTML = '';
    }
});

test('a reopened platform uses the new owner for settings and model access', async () => {
    const previous = installedPlatform();
    resetPlatformForTests();
    Reflect.deleteProperty(globalThis, slot);
    localStorage.clear();
    const scope = { account: 'a'.repeat(43), challenges: new Map<string, string>() };
    const windows = { broadcastSettingsChanged: () => {}, broadcastEvent: () => {}, afterWipe: () => {} };
    let active = true;
    const oldOwner = jest.fn((account: string) => active && account === scope.account);
    const newOwner = jest.fn((account: string) => account === scope.account);
    const configureTransformers = jest.fn(async () => {});

    try {
        installBookmarkletPlatform(localStorage, scope, { ownsAccount: oldOwner, isActive: () => active, windows });
        const platform = installedPlatform();
        if (!platform) throw new Error('Expected the bookmarklet platform');
        expect(() =>
            installBookmarkletPlatform(localStorage, scope, { ownsAccount: newOwner, isActive: () => true, windows }),
        ).toThrow('Platform already in use');
        await expect(platform.assets.visionModel.configureTransformers?.(invalid({}))).rejects.toThrow(
            'Model unavailable',
        );
        const settings = platform.storage.settingsFile(
            { prefKey: 'gurushots-config', filePath: () => '', sweep: 'none' },
            { rebase: (_base, ours) => ours, droppedSaves: DROPPED_SAVES },
        );
        const original = settings.readRaw();
        if (original === null) throw new Error('Expected initial browser settings');
        active = false;
        expect(() => settings.readRaw()).toThrow('Account ownership required');
        expect(settings.write(original)).toEqual({ ok: false });
        oldOwner.mockClear();

        expect(() =>
            installBookmarkletPlatform(
                localStorage,
                { ...scope, account: 'different' },
                {
                    ownsAccount: newOwner,
                    isActive: () => true,
                    windows,
                },
            ),
        ).toThrow('Platform already in use');
        installBookmarkletPlatform(localStorage, scope, {
            ownsAccount: newOwner,
            isActive: () => true,
            windows,
            configureTransformers,
        });
        expect(installedPlatform()).toBe(platform);
        expect(settings.readRaw()).toBe(original);
        expect(settings.write(original)).toEqual({ ok: true });
        expect(newOwner).toHaveBeenCalledWith(scope.account);
        expect(oldOwner).not.toHaveBeenCalled();
        expect(platform.capabilities.snapAllowed).toBe(true);
        await expect(platform.assets.visionModel.bundled()).resolves.toBe(true);
        const modelEnvironment = {};
        await platform.assets.visionModel.configureTransformers?.(invalid(modelEnvironment));
        expect(configureTransformers).toHaveBeenCalledWith(modelEnvironment);
    } finally {
        resetPlatformForTests();
        Reflect.deleteProperty(globalThis, slot);
        if (previous) installPlatform(previous);
        localStorage.clear();
    }
});

test('installs a scoped platform and runs an offline page fixture', async () => {
    const previous = installedPlatform();
    resetPlatformForTests();
    Reflect.deleteProperty(globalThis, slot);
    localStorage.clear();
    Object.defineProperty(window, 'crypto', { configurable: true, value: webcrypto });
    Object.defineProperty(window.navigator, 'locks', {
        configurable: true,
        value: {
            request: async (_name: string, _options: LockOptions, callback: LockGrantedCallback<void>) =>
                callback({ name: 'fixture', mode: 'exclusive' }),
        },
    });
    let account = 'account-fixture';
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ logged_in: true, id: account }) }) }),
        }),
    };
    try {
        const runtime = await createStandaloneRuntime({ win: window, doc: document, angular });
        expect(runtime).not.toBeNull();
        if (!runtime) return;
        const browser = installedPlatform();
        expect(browser?.capabilities.suppressLogs).toBe(true);
        expect(browser?.capabilities.snapAllowed).toBe(false);
        expect(browser?.paths.isSourceCode()).toBe(true);
        browser?.windows.broadcastSettingsChanged({});
        browser?.windows.broadcastEvent(invalid('fixture'), null);
        browser?.windows.afterWipe();
        expect(await browser?.wipe.nativeWipe()).toBeNull();
        await expect(browser?.http.adapter?.(invalid({}))).rejects.toThrow('Unavailable');
        expect(await browser?.assets.visionModel.bundled()).toBe(false);
        await expect(browser?.assets.readText('fixture')).rejects.toThrow('Unavailable');
        await expect(browser?.assets.readJson('fixture')).rejects.toThrow('Unavailable');
        expect(runtime.setSetting('exposure', 60)).toBe(true);
        expect(runtime.setSetting('exposure', 200)).toBe(false);
        expect(runtime.settings().exposure).toBe(60);
        expect(await createStandaloneRuntime({ win: window, doc: document, angular })).toBe(runtime);
        account = 'other-fixture';
        expect(runtime.setSetting('exposure', 50)).toBe(false);
        await runtime.controller.dispose();
        installBookmarkletPlatform(localStorage, { account: 'new-scope', challenges: new Map() });
        resetPlatformForTests();
        expect(() => installBookmarkletPlatform(localStorage, { account: 'new-scope', challenges: new Map() })).toThrow(
            'Platform unavailable',
        );
    } finally {
        resetPlatformForTests();
        Reflect.deleteProperty(globalThis, slot);
        if (previous) installPlatform(previous);
        localStorage.clear();
        document.body.innerHTML = '';
    }
});
