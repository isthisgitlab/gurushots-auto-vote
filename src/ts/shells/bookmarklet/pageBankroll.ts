import { readAccountPageObservable, type PageObservable } from './pageObservable';
import type { SiteAngular } from './pageAdapter';
import type { Bankroll } from '../../core/types/gurushots';

type SiteRecord = Record<string, unknown>;
const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;

type BankrollService = { getBankroll(): PageObservable };

function parseBankroll(value: unknown): Bankroll | null {
    if (
        !record(value) ||
        value.success !== true ||
        !record(value.bankroll) ||
        !Array.isArray(value.bankroll.challenges)
    )
        return null;
    const result: Bankroll = { keys: 0, swaps: 0, fills: 0, coins: 0 };
    const fields: Record<string, keyof Bankroll> = { KEYS: 'keys', SWAPS: 'swaps', FILLS: 'fills', COINS: 'coins' };
    for (const entry of value.bankroll.challenges) {
        if (!record(entry) || typeof entry.type !== 'string') continue;
        if (!Object.hasOwn(fields, entry.type)) continue;
        const field = fields[entry.type];
        const amount =
            typeof entry.amount === 'number'
                ? entry.amount
                : typeof entry.amount === 'string' && entry.amount.trim()
                  ? Number(entry.amount)
                  : NaN;
        if (!Number.isFinite(amount)) return null;
        result[field] = amount;
    }
    return result;
}

export async function readPageBankroll(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
): Promise<Bankroll | null> {
    const result = await readAccountPageObservable(doc, angular, accountId, (getService) => {
        const candidate = getService('BankrollService');
        if (!record(candidate) || typeof candidate.getBankroll !== 'function') return null;
        const service = candidate as BankrollService;
        return () => service.getBankroll();
    });
    return parseBankroll(result);
}
