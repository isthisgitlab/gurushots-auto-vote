import type { AppRuntimeContext } from './appRuntimeContext';

export async function createRosterScopes(
    initial: string[],
    digestChallenge: (id: string) => Promise<string>,
    isAccountReady: () => boolean,
): Promise<{ scopes: Map<string, string>; rememberRoster: AppRuntimeContext['rememberRoster'] }> {
    const scopes = new Map<string, string>();
    for (const id of initial) scopes.set(id, await digestChallenge(id));
    const scopesByRoster = {
        active: new Map(scopes),
        open: new Map<string, string>(),
        upcoming: new Map<string, string>(),
    };
    const rememberRoster = async (roster: keyof typeof scopesByRoster, ids: Array<string | number>) => {
        const updated = new Map<string, string>();
        for (const raw of ids) {
            const id = String(raw);
            updated.set(id, scopes.get(id) ?? (await digestChallenge(id)));
        }
        if (!isAccountReady()) return false;
        scopesByRoster[roster] = updated;
        scopes.clear();
        for (const records of Object.values(scopesByRoster)) {
            for (const [id, scope] of records) scopes.set(id, scope);
        }
        return true;
    };
    return { scopes, rememberRoster };
}
