import type { createPageRewards } from './pageRewards';
import type { createPageCurrencyStrategy } from './bridge/currency';
import type { createBookmarkletLibraryHandlers } from './bridge/library';
import type { PageChallenge, SiteAngular } from './pageAdapter';
import type { MutationLease } from './run/dispatcher';
import type { BookmarkletLogCode, createBookmarkletLogs } from './run/logs';
import type { createVerifiedModelConfigurator } from '../../platforms/browser/verifiedModelAssets';

export interface AppRuntimeContext {
    win: Window;
    doc: Document;
    angular: SiteAngular;
    account: string;
    accountScope: string;
    model?: ReturnType<typeof createVerifiedModelConfigurator>;
    operation: { cycle: AbortController | null };
    logs?: ReturnType<typeof createBookmarkletLogs>;
    rewards: ReturnType<typeof createPageRewards>;
    currencyStrategy: ReturnType<typeof createPageCurrencyStrategy>;
    libraryDeps: Parameters<typeof createBookmarkletLibraryHandlers>[0];
    findChallenge(id?: string | number | null): PageChallenge | null;
    isAccountReady(): boolean;
    invalidate(): void;
    currentLease(): MutationLease | null;
    withLease<T>(run: (current: MutationLease) => Promise<T>): Promise<T | null>;
    recordLog(code: BookmarkletLogCode): void;
    rememberRoster(roster: 'active' | 'open' | 'upcoming', ids: Array<string | number>): Promise<boolean>;
}
