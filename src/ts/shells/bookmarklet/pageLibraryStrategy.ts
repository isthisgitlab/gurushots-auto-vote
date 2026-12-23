import { normalizeLibraryOptions, MAX_LIBRARY_PAGES } from '../../core/api/libraryWalk';
import { LIBRARY_ORDERS } from '../../core/librarySort';
import { MIN_AUTOCOMPLETE_CHARS } from '../../core/settings/limits';
import { readPageAccount } from './pageAdapter';
import { readPageLibrary } from './pageLibrary';
import { readPageOpenLibrary } from './pageOpenLibrary';
import type { LibraryOptions, LibraryWalk } from '../../core/api/libraryWalk';
import type { ImageRecord, LibraryPhoto } from '../../core/types/gurushots';
import type { LibraryUsage } from '../../core/types/photoPicker';
import type { PageChallenge, SiteAngular } from './pageAdapter';
import type { PageLibraryQuery } from './pageLibrary';

type Dependencies = {
    doc: Document;
    angular: SiteAngular;
    accountId: string;
    findChallenge?(id: string | number): PageChallenge | null;
};
type RestManager = {
    getImageData(id: string | number): Promise<unknown>;
    searchAutocomplete(term: string, memberId: string): Promise<unknown>;
};
const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const isPhoto = (value: unknown): value is LibraryPhoto => record(value) && typeof value.id === 'string';

type PageReader = (id: string | number, options: LibraryOptions) => Promise<LibraryPhoto[] | null>;

const walkPageLibrary = async (
    page: PageReader,
    ready: () => boolean,
    challengeId: string | number,
    options: Omit<LibraryOptions, 'paginate'>,
): Promise<LibraryWalk> => {
    const { limit, start } = normalizeLibraryOptions(options);
    const items = new Map<string, LibraryPhoto>();
    const skipped = new Set<string>();
    let counted = 0;
    let nextStart = start;
    const begin = Date.now();
    const budget =
        typeof options.budgetMs === 'number' && Number.isFinite(options.budgetMs) && options.budgetMs > 0
            ? options.budgetMs
            : 20000;
    const result = (stop: NonNullable<LibraryWalk['stop']>): LibraryWalk => {
        if (stop !== 'end' && options.readState?.truncated !== undefined) options.readState.truncated = true;
        return {
            items: [...items.values()],
            truncated: stop !== 'end',
            nextStart,
            stop,
            ...(options.skip ? { skipped: [...skipped] } : {}),
        };
    };
    for (let index = 0; index < MAX_LIBRARY_PAGES * (options.skip ? 2 : 1); index++) {
        if (index && Date.now() - begin >= budget) return result('budget');
        const photos = await page(challengeId, { ...options, start: nextStart });
        if (!ready()) {
            items.clear();
            skipped.clear();
            if (options.readState) options.readState.firstPageFailed = true;
            return result('failed');
        }
        if (!photos) {
            if (index === 0 && options.readState) options.readState.firstPageFailed = true;
            return result('failed');
        }
        for (const item of photos) {
            if (options.skip?.(item)) {
                if (!items.has(item.id)) skipped.add(item.id);
                continue;
            }
            if (items.has(item.id)) continue;
            items.set(item.id, item);
            skipped.delete(item.id);
            if (options.counts?.(item) ?? true) counted++;
        }
        nextStart += limit;
        if (photos.length < limit) return result('end');
        if (options.maxKept !== undefined && counted >= options.maxKept) return result('batch');
        if (options.skip && options.maxKept === undefined && items.size >= MAX_LIBRARY_PAGES * limit)
            return result('batch');
    }
    return result('page-cap');
};

export function createPageLibraryStrategy(deps: Dependencies) {
    const ready = () => readPageAccount(deps.doc, deps.angular) === deps.accountId;
    const read = async (challengeId: string | number, query: Omit<PageLibraryQuery, 'c_id' | 'member_id'>) => {
        if (!ready()) return null;
        const target = deps.findChallenge?.(challengeId);
        const request = { ...query, c_id: String(challengeId), member_id: deps.accountId };
        return target
            ? readPageLibrary(deps.doc, deps.angular, deps.accountId, target, request)
            : readPageOpenLibrary(deps.doc, deps.angular, deps.accountId, request);
    };
    const rest = (): RestManager | null => {
        const pages = deps.doc.querySelectorAll('ng1-challenges-joined');
        if (pages.length !== 1) return null;
        const candidate: unknown = deps.angular.element(pages[0]).injector()?.get('RestManager');
        if (
            !record(candidate) ||
            typeof candidate.getImageData !== 'function' ||
            typeof candidate.searchAutocomplete !== 'function'
        )
            return null;
        return candidate as RestManager;
    };
    const page = async (challengeId: string | number, options: LibraryOptions): Promise<LibraryPhoto[] | null> => {
        try {
            const { limit, start, search, usage, order } = normalizeLibraryOptions(options);
            const result = await read(challengeId, {
                limit,
                start,
                search: search ?? null,
                usage: usage === 'swap' ? 'swap' : 'submit',
                ...(order === 'default' ? {} : LIBRARY_ORDERS[order ?? 'votes']),
            });
            if (
                !ready() ||
                !record(result) ||
                result.success !== true ||
                !Array.isArray(result.items) ||
                !result.items.every(isPhoto)
            )
                return null;
            return result.items;
        } catch {
            return null;
        }
    };
    const getLibrarySuggestedIds = async (challengeId: string | number, _token: string, usage?: LibraryUsage) => {
        const result = await read(challengeId, {
            start: 0,
            limit: 1,
            search: null,
            usage: usage ?? 'submit',
        });
        if (!ready() || !record(result) || result.success !== true || !Array.isArray(result.items)) return null;
        const suggested: unknown[] = Array.isArray(result.suggested) ? result.suggested : [];
        return suggested.flatMap((item) =>
            record(item) && (typeof item.id === 'number' || typeof item.id === 'string') ? [String(item.id)] : [],
        );
    };
    const getEligiblePhotosWalk = (
        challengeId: string | number,
        _token: string,
        options: Omit<LibraryOptions, 'paginate'> = {},
    ) => walkPageLibrary(page, ready, challengeId, options);
    const getEligiblePhotos = async (
        challengeId: string | number,
        token: string,
        options: Omit<LibraryOptions, 'skip'> = {},
    ): Promise<LibraryPhoto[]> => {
        if (options.paginate === true) return (await getEligiblePhotosWalk(challengeId, token, options)).items;
        const result = await page(challengeId, options);
        if (!result && options.readState) options.readState.firstPageFailed = true;
        if (
            result &&
            options.readState?.truncated !== undefined &&
            result.length >= normalizeLibraryOptions(options).limit
        )
            options.readState.truncated = true;
        return result ?? [];
    };
    const getImageData = async (id: string | number, _token: string): Promise<ImageRecord | null> => {
        try {
            if (!ready()) return null;
            const response = await rest()?.getImageData(id);
            return ready() && record(response) && response.success === true && record(response.data)
                ? response.data
                : null;
        } catch {
            return null;
        }
    };
    const searchTagAutocomplete = async (_token: string, term: string, memberId: string): Promise<string[]> => {
        const text = typeof term === 'string' ? term.trim() : '';
        if (text.length < MIN_AUTOCOMPLETE_CHARS || memberId !== deps.accountId) return [];
        try {
            if (!ready()) return [];
            const response = await rest()?.searchAutocomplete(text, memberId);
            if (!ready() || !record(response) || !Array.isArray(response.items)) return [];
            return response.items
                .slice(0, 25)
                .filter((item): item is string => typeof item === 'string')
                .map((item) => item.trim().toLowerCase())
                .filter((item) => item.length > 0 && item.length <= 120);
        } catch {
            return [];
        }
    };
    const getCurrentMemberProfile = async (_token: string) => (ready() ? { id: deps.accountId, userName: '' } : null);
    return {
        getEligiblePhotos,
        getEligiblePhotosWalk,
        getImageData,
        searchTagAutocomplete,
        getCurrentMemberProfile,
        getLibrarySuggestedIds,
    };
}
