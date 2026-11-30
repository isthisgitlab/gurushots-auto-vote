/**
 * Tests for computations.handlers — get-deadline-actions, the read-only
 * per-card deadline timeline. Covers the renderer-supplied-argument
 * validation (defense-in-depth on the challenge id), delegation to
 * VotingLogic.describeDeadlineActions with a unix-seconds `now`, and the
 * never-throw error envelope (which must not leak the internal message).
 */

jest.mock('../../src/ts/core/services/VotingLogic', () => ({ describeDeadlineActions: jest.fn() }));
jest.mock('../../src/ts/core/settings', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/settings')>('../../src/ts/core/settings'),
}));
jest.mock('../../src/ts/core/scenarioStateStore', () => ({
    __esModule: true,
    ...jest.requireActual<typeof import('../../src/ts/core/scenarioStateStore')>(
        '../../src/ts/core/scenarioStateStore',
    ),
}));

import type { Challenge } from '../../src/ts/core/types/gurushots';
import { MAX_CADENCE_INPUT_IDS } from '../../src/ts/core/scheduling/cadenceInputs';
import { invalid } from '../helpers/invalid';

import votingLogicModule = require('../../src/ts/core/services/VotingLogic');
const votingLogic = jest.mocked(votingLogicModule);
import settingsModule = require('../../src/ts/core/settings');
import scenarioStateStore = require('../../src/ts/core/scenarioStateStore');
import type * as computations_handlersModule from '../../src/ts/core/ipc/computations.handlers';
const { buildHandlers } = require('../../src/ts/core/ipc/computations.handlers') as typeof computations_handlersModule;

let handler: ReturnType<typeof buildHandlers>['get-deadline-actions'];

beforeEach(() => {
    jest.clearAllMocks();
    handler = buildHandlers()['get-deadline-actions'];
});

describe('get-cadence-inputs', () => {
    test.each([null, '7', [null], Array(1), Array(MAX_CADENCE_INPUT_IDS + 1).fill('7')].map((ids) => [ids]))(
        'refuses invalid IDs: %p',
        async (ids) => {
            const read = jest.spyOn(settingsModule, 'captureCadenceInputs');
            try {
                await expect(buildHandlers()['get-cadence-inputs'](null, invalid(ids))).resolves.toEqual({
                    success: false,
                    error: 'invalid-args',
                });
                expect(read).not.toHaveBeenCalled();
            } finally {
                read.mockRestore();
            }
        },
    );

    test('waits for shared scenario state before taking the settings snapshot', async () => {
        let completeRefresh!: () => void;
        const refresh = jest.spyOn(scenarioStateStore, 'refreshScenarioStateAsync').mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    completeRefresh = resolve;
                }),
        );
        const snapshot = {
            lastMinuteCheckMinutes: null,
            rows: [{ id: '7', values: { autoSubmitSchedule: null }, status: null }],
        };
        const read = jest.spyOn(settingsModule, 'captureCadenceInputs').mockReturnValueOnce(snapshot);
        try {
            const result = buildHandlers()['get-cadence-inputs'](null, [7]);
            expect(read).not.toHaveBeenCalled();
            completeRefresh();
            await expect(result).resolves.toEqual({ success: true, ...snapshot });
            expect(read).toHaveBeenCalledTimes(1);
        } finally {
            refresh.mockRestore();
            read.mockRestore();
        }
    });

    test('returns a fixed failure when the capture throws', async () => {
        const read = jest.spyOn(settingsModule, 'captureCadenceInputs').mockImplementationOnce(() => {
            throw new Error('test failure');
        });
        try {
            await expect(buildHandlers()['get-cadence-inputs'](null, [])).resolves.toEqual({
                success: false,
                error: 'cadence-inputs-unavailable',
            });
        } finally {
            read.mockRestore();
        }
    });
});

describe('get-deadline-actions', () => {
    test.each([
        ['null', null],
        ['undefined', undefined],
        ['a string', 'c1'],
        ['a number', 7],
        ['an array', [{ id: 1 }]],
    ])('rejects %s as the challenge', async (_label, challenge) => {
        await expect(handler({}, invalid(challenge))).resolves.toEqual({ success: false, error: 'invalid challenge' });
        expect(votingLogic.describeDeadlineActions).not.toHaveBeenCalled();
    });

    test.each([
        ['missing', {}],
        ['an object', { id: { $ne: 1 } }],
        ['an array', { id: [1] }],
        ['a boolean', { id: true }],
    ])('rejects a challenge whose id is %s', async (_label, challenge) => {
        await expect(handler({}, invalid(challenge))).resolves.toEqual({
            success: false,
            error: 'invalid challenge id',
        });
        expect(votingLogic.describeDeadlineActions).not.toHaveBeenCalled();
    });

    test('a challenge whose scenario settings are unavailable is refused with the fixed code', async () => {
        jest.spyOn(settingsModule, 'scenarioSubjectAvailable').mockReturnValueOnce(false);
        await expect(handler({}, invalid<Challenge>({ id: 7, close_time: 999 }))).resolves.toEqual({
            success: false,
            error: 'scenario-settings-unavailable',
        });
        expect(votingLogic.describeDeadlineActions).not.toHaveBeenCalled();
    });

    test.each([
        ['string', 'c1'],
        ['number', 42],
    ])('passes a challenge with a %s id and the current unix time to VotingLogic', async (_label, id) => {
        const actions = [{ kind: 'boost', at: 100 }];
        votingLogic.describeDeadlineActions.mockReturnValue(
            invalid({ actions, boostBlocked: true, boostPinSubmits: true, extra: 'dropped' }),
        );
        const challenge = invalid<Challenge>({ id, close_time: 999 });
        const before = Math.floor(Date.now() / 1000);

        const result = await handler({}, challenge);

        const after = Math.floor(Date.now() / 1000);
        expect(result).toEqual({ success: true, actions, boostBlocked: true, boostPinSubmits: true });
        const [passedChallenge, now] = votingLogic.describeDeadlineActions.mock.calls[0];
        expect(passedChallenge).toBe(challenge);
        expect(Number.isInteger(now)).toBe(true);
        expect(now).toBeGreaterThanOrEqual(before);
        expect(now).toBeLessThanOrEqual(after);
    });

    test('forwards boostPinSubmits from the view and passes it the mode-aware ledger', async () => {
        votingLogic.describeDeadlineActions.mockReturnValue(invalid({ actions: [], boostPinSubmits: true }));
        const result = await handler({}, invalid<Challenge>({ id: 1 }));
        expect(result).toEqual({ success: true, actions: [], boostPinSubmits: true });
        const [, , entryAges] = votingLogic.describeDeadlineActions.mock.calls[0];
        // The mode-aware selector: real settings here read non-mock, so the persisted ledger.
        expect(entryAges).toBeDefined();
        expect(entryAges).not.toBeNull();
    });

    test('returns a generic failure (no internal message) when VotingLogic throws', async () => {
        votingLogic.describeDeadlineActions.mockImplementation(() => {
            throw new Error('internal detail');
        });
        await expect(handler({}, invalid<Challenge>({ id: 1 }))).resolves.toEqual({
            success: false,
            error: 'Failed to compute deadline actions',
        });
    });
});
