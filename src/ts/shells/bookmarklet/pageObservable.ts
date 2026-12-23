import { readPageAccount, type SiteAngular } from './pageAdapter';

type Observer = { next(value: unknown): void; error(): void; complete(): void };
type Subscription = { unsubscribe(): void };
export type PageObservable = { subscribe(observer: Observer): Subscription };

async function readPageObservable(open: () => PageObservable): Promise<unknown> {
    let subscription: Subscription | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await new Promise<unknown>((resolve) => {
            const unavailable = () => resolve(null);
            timer = setTimeout(unavailable, 30_000);
            subscription = open().subscribe({ next: resolve, error: unavailable, complete: unavailable });
        });
    } finally {
        clearTimeout(timer);
        subscription?.unsubscribe();
    }
}

export async function readAccountPageObservable(
    doc: Document,
    angular: SiteAngular,
    accountId: string,
    prepare: (getService: (name: string) => unknown) => (() => PageObservable) | null,
): Promise<unknown> {
    const hosts = doc.querySelectorAll('ng1-challenges-joined');
    const ownsAccount = () => readPageAccount(doc, angular) === accountId;
    if (hosts.length !== 1 || !accountId || !ownsAccount()) return null;
    try {
        const injector = angular.element(hosts[0]).injector();
        const open = prepare((name) => injector?.get(name));
        if (!open || !ownsAccount()) return null;
        const result = await readPageObservable(open);
        return ownsAccount() ? result : null;
    } catch {
        return null;
    }
}
