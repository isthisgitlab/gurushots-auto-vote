import { standaloneThreshold } from '../../src/ts/shells/bookmarklet/run/cadence';
import { computeNextCycleDelayMs } from '../../src/ts/core/scheduling/thresholdWindow';
import type { Challenge } from '../../src/ts/core/types/gurushots';

const now = 100000;
const challenge: Challenge = {
    id: 'fixture',
    title: 'Fixture',
    type: 'regular',
    start_time: 1,
    close_time: now + 3700,
    entries: 1,
    players: 1,
};
const options = {
    normalDelayMs: 180000,
    lastMinuteCheckMinutes: 1,
    minGapMs: 5000,
};

test('wakes at the ordinary final-window boundary when the pre-final top-up is disabled', async () => {
    const decision = await computeNextCycleDelayMs([challenge], now, {
        ...options,
        resolveThreshold: () => standaloneThreshold(challenge, now, 5, true, 3600),
        resolveFinalWindowTopUp: () => ({ enabled: false, leadSec: 900, durationSec: 3600 }),
    });
    expect(decision.delayMs).toBe(100000);
});

test.each([
    ['disabled', challenge, now, false, 3600, 5],
    ['at boundary', challenge, now + 100, true, 3600, 5],
    ['after boundary', challenge, now + 101, true, 3600, 5],
    ['missing challenge', undefined, now, true, 3600, 5],
    ['earlier last-minute boundary', challenge, now, true, 3600, 90],
] as const)('uses the last-minute threshold when %s', (_label, current, at, enabled, duration, lastMinute) => {
    expect(standaloneThreshold(current, at, lastMinute, enabled, duration)).toBe(lastMinute);
});

test('returns to normal cadence after the ordinary boundary has been reached', async () => {
    const at = now + 100;
    const decision = await computeNextCycleDelayMs([challenge], at, {
        ...options,
        resolveThreshold: () => standaloneThreshold(challenge, at, 5, true, 3600),
    });
    expect(decision.delayMs).toBe(180000);
    expect(decision.mode).toBe('normal');
});

test('still respects an earlier pre-final top-up boundary', async () => {
    const earlier = { ...challenge, close_time: now + 4600 };
    const decision = await computeNextCycleDelayMs([earlier], now, {
        ...options,
        resolveThreshold: () => standaloneThreshold(earlier, now, 5, true, 3600),
        resolveFinalWindowTopUp: () => ({ enabled: true, leadSec: 900, durationSec: 3600 }),
    });
    expect(decision.delayMs).toBe(100000);
    expect(decision.mode).toBe('pre-final-window');
});
