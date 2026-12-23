import { createRosterScopes } from '../../src/ts/shells/bookmarklet/rosterScopes';

test('a late roster cannot replace the account scopes after an account switch', async () => {
    let accountReady = true;
    const challengeDigest = jest.fn(async (id: string) => {
        if (id === 'other') accountReady = false;
        return `opaque-${id}`;
    });
    const { scopes, rememberRoster } = await createRosterScopes(['active'], challengeDigest, () => accountReady);

    await expect(rememberRoster('upcoming', ['active', 42])).resolves.toBe(true);
    expect(challengeDigest.mock.calls).toEqual([['active'], ['42']]);
    await expect(rememberRoster('active', ['other'])).resolves.toBe(false);
    expect([...scopes]).toEqual([
        ['active', 'opaque-active'],
        ['42', 'opaque-42'],
    ]);

    accountReady = true;
    await expect(rememberRoster('active', [])).resolves.toBe(true);
    await expect(rememberRoster('upcoming', [42])).resolves.toBe(true);
    expect([...scopes]).toEqual([['42', 'opaque-42']]);
});
