import type { Challenge } from '../../../core/types/gurushots';

export function standaloneThreshold(
    challenge: Challenge | undefined,
    now: number,
    lastMinute: number,
    finalWindowEnabled: boolean,
    finalWindowSeconds: number,
): number {
    if (challenge && finalWindowEnabled && challenge.close_time - now > finalWindowSeconds)
        return Math.max(lastMinute, finalWindowSeconds / 60);
    return lastMinute;
}
