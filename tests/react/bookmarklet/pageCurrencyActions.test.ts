import { invalid } from '../../helpers/invalid';
import { listPageChallenges } from '../../../src/ts/shells/bookmarklet/pageAdapter';
import { preparePageCurrencyAction } from '../../../src/ts/shells/bookmarklet/pageCurrencyActions';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

function fixture() {
    document.body.innerHTML = '<ng1-challenges-joined><challenges-item></challenges-item></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const challenge = {
        id: 'challenge',
        title: 'Title',
        type: 'flash',
        start_time: new Date(1000),
        close_time: new Date(2000),
        entries: 1,
        players: 2,
        member: { ranking: { exposure: { exposure_factor: 50 } } },
    };
    const controller = { challenge };
    const service = {
        exposureAutofill: jest.fn(async () => ({ success: true })),
        keyUnlock: jest.fn(async () => ({ success: true })),
    };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({
                get: (name) => (name === 'MemberService' ? { getCurrentMember: () => member } : service),
            }),
        }),
    };
    const target = listPageChallenges(document, angular, 'account')?.[0];
    if (!target) throw new Error('Missing fixture challenge');
    return { member, challenge, service, angular, target };
}

test.each(['fill', 'key'] as const)('dispatches %s once for the bound challenge', async (action) => {
    const f = fixture();
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, action);
    expect(await run?.()).toBe('confirmed');
    expect(await run?.()).toBe('blocked');
    if (action === 'fill')
        expect(f.service.exposureAutofill).toHaveBeenCalledWith({
            el: 'my_challenges',
            el_id: 'account',
            challenge_ids: ['challenge'],
        });
    else expect(f.service.keyUnlock).toHaveBeenCalledWith(f.challenge, 'EXPOSURE_BOOST');
});

test('blocks an account change before the action', async () => {
    const f = fixture();
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, 'fill');
    f.member.id = 'other';
    expect(await run?.()).toBe('blocked');
    expect(f.service.exposureAutofill).not.toHaveBeenCalled();
});

test('reports a refused action and does not retry it', async () => {
    const f = fixture();
    f.service.keyUnlock.mockResolvedValueOnce({ success: false });
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, 'key');
    expect(await run?.()).toBe('refused');
    expect(await run?.()).toBe('blocked');
    expect(f.service.keyUnlock).toHaveBeenCalledTimes(1);
});

test('reports an unanswered action as uncertain', async () => {
    const f = fixture();
    f.service.exposureAutofill.mockRejectedValueOnce(new Error('unanswered'));
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, 'fill');
    expect(await run?.()).toBe('uncertain');
    expect(f.service.exposureAutofill).toHaveBeenCalledTimes(1);
});

test('rejects missing account or stale challenge before preparing', () => {
    const f = fixture();
    expect(preparePageCurrencyAction(document, f.angular, '', f.target, 'fill')).toBeNull();
    f.member.id = 'other';
    expect(preparePageCurrencyAction(document, f.angular, 'account', f.target, 'fill')).toBeNull();
});

test('blocks when the site service is unavailable', async () => {
    const f = fixture();
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, 'fill');
    Reflect.deleteProperty(f.service, 'keyUnlock');
    expect(await run?.()).toBe('blocked');
    expect(f.service.exposureAutofill).not.toHaveBeenCalled();
});

test('reports malformed responses and account changes as uncertain', async () => {
    const f = fixture();
    f.service.exposureAutofill.mockImplementationOnce(async () => {
        f.member.id = 'other';
        return { success: true };
    });
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, 'fill');
    expect(await run?.()).toBe('uncertain');
});

test('blocks when the site injector throws', async () => {
    const f = fixture();
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, 'fill');
    const original = f.angular.element;
    f.angular.element = (element) => {
        const adapter = original(element);
        return {
            ...adapter,
            injector: () => ({
                get: (name) => {
                    if (name === 'challengeService') throw new Error('unavailable');
                    return adapter.injector()?.get(name);
                },
            }),
        };
    };
    expect(await run?.()).toBe('blocked');
});

test('reports a response without a success flag as uncertain', async () => {
    const f = fixture();
    f.service.keyUnlock.mockResolvedValueOnce(invalid<{ success: boolean }>({}));
    const run = preparePageCurrencyAction(document, f.angular, 'account', f.target, 'key');
    expect(await run?.()).toBe('uncertain');
});
