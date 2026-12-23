import { readPageAccount } from './pageAdapter';
import type { SiteAngular } from './pageAdapter';
import type { Bankroll } from '../../core/types/gurushots';

type SiteRecord = Record<string, unknown>;
const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;

type Observer = { next(value: unknown): void; error(): void; complete(): void };
type Subscription = { unsubscribe(): void };
type BankrollService = { getBankroll(): { subscribe(observer: Observer): Subscription } };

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
    const pages = doc.querySelectorAll('ng1-challenges-joined');
    if (pages.length !== 1 || !accountId || readPageAccount(doc, angular) !== accountId) return null;
    try {
        const candidate: unknown = angular.element(pages[0]).injector()?.get('BankrollService');
        if (
            !record(candidate) ||
            typeof candidate.getBankroll !== 'function' ||
            readPageAccount(doc, angular) !== accountId
        )
            return null;
        const service = candidate as BankrollService;
        const result = await new Promise<unknown>((resolve) => {
            let subscription: Subscription | undefined;
            let settled = false;
            const finish = (value: unknown) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try {
                    subscription?.unsubscribe();
                } finally {
                    resolve(value);
                }
            };
            const timer = setTimeout(() => finish(null), 30000);
            try {
                subscription = service
                    .getBankroll()
                    .subscribe({ next: finish, error: () => finish(null), complete: () => finish(null) });
                if (settled) subscription.unsubscribe();
            } catch {
                finish(null);
            }
        });
        return readPageAccount(doc, angular) === accountId ? parseBankroll(result) : null;
    } catch {
        return null;
    }
}
