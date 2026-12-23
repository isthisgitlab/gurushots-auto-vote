import { invalid } from '../../helpers/invalid';
import {
    closeUnselectedPageBallot,
    enterPageBallot,
    listPageChallenges,
    openPageChallenge,
    pageVerificationOrObstruction,
    readPageAccount,
    readPageBallot,
    submitPageBallot,
} from '../../../src/ts/shells/bookmarklet/pageAdapter';
import type { SiteAngular } from '../../../src/ts/shells/bookmarklet/pageAdapter';

function fixture(full = false, silent = false) {
    document.body.innerHTML =
        '<modal-vote><div class="modal-vote__photo"><span data-gstoken="photo-1"></span><div class="modal-vote__photo__vote--s--"></div></div><div class="modal-vote__submit--s--"></div><div ng-click="$ctrl.exposureFullDoneVoting()"></div><div ng-click="$ctrl.exposureNotFullDoneVoting()"></div></modal-vote>';
    const modal = document.querySelector('modal-vote')!;
    const member = { id: 'account', logged_in: true };
    let listener: (() => void) | undefined;
    const service = { getCurrentMember: () => member };
    const controller = {
        member,
        challenge: { id: 'challenge' },
        data: { challenge: { id: 'challenge' } },
        mode: 'member_joined',
        busy: false,
        state: 'photos',
        initialExposureFactor: full ? 99 : 20,
        exposure: { exposure_factor: full ? 99 : 20, vote_ratio: 1 },
        voteLimit: 5,
        photos: [{ token: 'photo-1', voted: false }],
        photosBank: [],
        voted: {} as Record<string, string>,
        mediatorService: {
            on: () => ({
                subscribe: (callback: () => void) => {
                    listener = callback;
                    return {
                        unsubscribe: () => {
                            listener = undefined;
                        },
                    };
                },
            }),
        },
    };
    const angular: SiteAngular = {
        element: () => ({ controller: () => controller, injector: () => ({ get: () => service }) }),
    };
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', () => {
        controller.voted['photo-1'] = 'photo-1';
        controller.exposure.exposure_factor += 1;
        if (full) controller.state = 'message';
    });
    const confirm = (): void => {
        listener?.();
        controller.voted = {};
        controller.busy = false;
        if (full) modal.remove();
        else controller.state = 'message';
    };
    const submit = (): void => {
        controller.busy = true;
        if (!silent) confirm();
    };
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', submit);
    modal.querySelector('[ng-click="$ctrl.exposureFullDoneVoting()"]')!.addEventListener('click', submit);
    modal
        .querySelector('[ng-click="$ctrl.exposureNotFullDoneVoting()"]')!
        .addEventListener('click', () => modal.remove());
    return { modal, member, controller, angular, confirm };
}

test('only closes the ballot while it is unselected and still belongs to the account', () => {
    const { angular, controller, member, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account')!;
    const close = document.createElement('button');
    close.className = 'modal-vote__close';
    close.setAttribute('ng-click', '$ctrl.close()');
    const listener = jest.fn(() => modal.remove());
    close.addEventListener('click', listener);
    modal.append(close);
    controller.voted['photo-1'] = 'photo-1';
    expect(closeUnselectedPageBallot(document, angular, ballot)).toBe(false);
    controller.voted = {};
    member.id = 'other';
    expect(closeUnselectedPageBallot(document, angular, ballot)).toBe(false);
    expect(listener).not.toHaveBeenCalled();
    member.id = 'account';
    expect(closeUnselectedPageBallot(document, angular, ballot)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
});

test.each([false, true])('confirms the normal ballot action when full=%s', async (full) => {
    const { angular, modal } = fixture(full);
    const ballot = readPageBallot(document, angular, 'account');
    expect(ballot?.images).toEqual([{ id: 'photo-1', ratio: 1 }]);
    expect(ballot).not.toBeNull();
    if (!ballot) return;
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('confirmed');
    expect(modal.isConnected).toBe(false);
});

test('blocks a changed account, malformed inputs and verification before dispatch', async () => {
    const { angular, member, controller } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    expect(ballot).not.toBeNull();
    if (!ballot) return;
    expect(
        await submitPageBallot(document, angular, ballot, ['photo-1'], () => true, new AbortController().signal),
    ).toBe('blocked');
    member.id = 'other';
    expect(
        await submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).toBe('blocked');
    member.id = 'account';
    controller.exposure.vote_ratio = NaN;
    expect(readPageBallot(document, angular, 'account')).toBeNull();
});

test('treats a refresh during the success event as uncertain', async () => {
    const { angular, controller, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', () => {
        controller.photos = [];
    });
    expect(
        await submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).toBe('uncertain');
});

test('validates challenge timing and opens only the bound Vote control', () => {
    document.body.innerHTML =
        '<ng1-challenges-joined><challenges-item><app-active-challenge-action-button-component [type]="$ctrl.ActiveChallengeActionButtonType.VOTE"><div class="action-button"><i class="icon-voting"></i></div></app-active-challenge-action-button-component></challenges-item></ng1-challenges-joined>';
    const member = { id: 'account', logged_in: true };
    const controller = {
        challenge: {
            id: 'challenge',
            title: 'Title',
            type: 'flash',
            start_time: new Date(1000),
            close_time: new Date(2000),
            entries: 1,
            players: 2,
            member: { ranking: { exposure: { exposure_factor: 50 } } },
        },
    };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({ get: () => ({ getCurrentMember: () => member }) }),
        }),
    };
    const challenges = listPageChallenges(document, angular, 'account');
    expect(challenges?.[0]).toMatchObject({ start_time: 1, close_time: 2, entries: 1 });
    if (!challenges?.[0]) throw new Error('fixture challenge missing');
    const click = jest.fn();
    document.querySelector('.action-button')!.addEventListener('click', click);
    expect(openPageChallenge(document, angular, 'account', challenges[0])).toBe(true);
    expect(click).toHaveBeenCalledTimes(1);
    controller.challenge.start_time = new Date(NaN);
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
});

test('projects site challenge data without losing its row and controller', () => {
    document.body.innerHTML = '<ng1-challenges-joined><challenges-item></challenges-item></ng1-challenges-joined>';
    const row = document.querySelector('challenges-item')!;
    const challenge = {
        id: 12,
        title: 'Fixture',
        type: 'default',
        start_time: new Date(1000),
        close_time: new Date(2000),
        entries: 2,
        players: 3,
        max_photo_submits: 4,
        boost_enable: true,
        turbo_enable: true,
        tags: ['nature'],
        ranking_levels: { level_1: 50 },
        first_prizes: [{ type: 'coins', amount: 5 }],
        achievements_and_prizes: [
            { title: 'First', rank: { min_rank: 1, max_rank: 1 }, prizes: [{ type: 'coins', amount: 5 }] },
        ],
        image: { id: 'cover', member_id: 'owner' },
        member: {
            boost: { state: 'AVAILABLE', timeout: 1500 },
            turbo: { state: 'WON', mode: 'classic', time_to_open: 1400 },
            ranking: {
                exposure: { exposure_factor: 30, vote_ratio: 2 },
                total: { rank: 7, votes: 20, level_name: 'Rookie' },
                entries: [
                    { id: 'photo-1', votes: 10, boosting: true, turbo: false },
                    { id: 'photo-2', turbo: true },
                ],
            },
        },
    };
    const controller = { challenge };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ id: 'account', logged_in: true }) }) }),
        }),
    };
    const projected = listPageChallenges(document, angular, 'account')?.[0];
    expect(projected).toMatchObject({
        id: '12',
        max_photo_submits: 4,
        boost_enable: true,
        turbo_enable: true,
        tags: ['nature'],
        ranking_levels: { level_1: 50 },
        first_prizes: challenge.first_prizes,
        achievements_and_prizes: challenge.achievements_and_prizes,
        image: { id: 'cover', member_id: 'owner' },
        member: challenge.member,
    });
    expect(projected?.row).toBe(row);
    expect(projected?.controller).toBe(controller);
    challenge.member.ranking.entries = invalid([null]);
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.ranking.entries = invalid([{ id: '' }]);
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.ranking.entries = invalid([{ id: 'same' }, { id: 'same' }]);
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.ranking.entries = invalid('bad');
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.ranking.entries = [{ id: 'photo-1', votes: 10, boosting: true, turbo: false }];
    challenge.achievements_and_prizes = invalid([{ title: 'tier', rank: null, prizes: null }]);
    expect(listPageChallenges(document, angular, 'account')?.[0]).toMatchObject({
        achievements_and_prizes: [{ title: 'tier' }],
    });
    challenge.first_prizes = invalid('bad');
    expect(listPageChallenges(document, angular, 'account')?.[0]?.first_prizes).toBeUndefined();
    challenge.ranking_levels = invalid({ level_1: 'bad' });
    expect(listPageChallenges(document, angular, 'account')?.[0]?.ranking_levels).toEqual({});
    challenge.ranking_levels = invalid(null);
    expect(listPageChallenges(document, angular, 'account')?.[0]?.ranking_levels).toBeUndefined();
    challenge.member.ranking.entries[0].boosting = invalid('yes');
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.ranking.entries[0].boosting = true;
    challenge.member.boost = invalid('bad');
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.boost = { state: 'AVAILABLE', timeout: 1500 };
    challenge.member.turbo = invalid('bad');
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.turbo = { state: 'WON', mode: 'classic', time_to_open: 1400 };
    challenge.member.boost.timeout = NaN;
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    challenge.member.boost.timeout = 1500;
    challenge.member.turbo.time_to_open = -1;
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
});

test('blocks visible verification and unrelated dialogs without selecting a photo', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const click = jest.fn();
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', click);
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    expect(pageVerificationOrObstruction(document, modal)).toBe(true);
    expect(
        await submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).toBe('blocked');
    expect(click).not.toHaveBeenCalled();
    dialog.hidden = true;
    expect(pageVerificationOrObstruction(document, modal)).toBe(false);
    dialog.remove();
    const captcha = document.createElement('iframe');
    captcha.title = 'recaptcha challenge';
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    document.body.append(captcha);
    expect(pageVerificationOrObstruction(document, modal)).toBe(true);
    error.mockRestore();
});

test('aborting after dispatch is uncertain and leaves the modal open', async () => {
    const { angular, modal } = fixture(false, true);
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const abort = new AbortController();
    const result = submitPageBallot(document, angular, ballot, ['photo-1'], () => false, abort.signal);
    abort.abort();
    await expect(result).resolves.toBe('uncertain');
    expect(modal.isConnected).toBe(true);
});

test('a verification dialog appearing after dispatch makes the result uncertain', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', () => {
        const dialog = document.createElement('div');
        dialog.setAttribute('role', 'dialog');
        document.body.append(dialog);
    });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('uncertain');
    expect(modal.isConnected).toBe(true);
});

test('reads the current account and rejects logout', () => {
    fixture();
    const member = { id: 'account', logged_in: true };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({ get: () => ({ getCurrentMember: () => member }) }),
        }),
    };
    expect(readPageAccount(document, angular)).toBe('account');
    member.logged_in = false;
    expect(readPageAccount(document, angular)).toBeNull();
});

test('refuses disabled, ambiguous, and missing Vote controls', () => {
    document.body.innerHTML =
        '<ng1-challenges-joined><challenges-item><app-active-challenge-action-button-component [type]="$ctrl.ActiveChallengeActionButtonType.VOTE"><div class="action-button"><i class="icon-voting"></i></div></app-active-challenge-action-button-component></challenges-item></ng1-challenges-joined>';
    const controller = {
        challenge: {
            id: 'c',
            title: 'Title',
            type: 'flash',
            start_time: new Date(1000),
            close_time: new Date(2000),
            entries: 1,
            players: 2,
            member: { ranking: { exposure: { exposure_factor: 50 } } },
        },
    };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ id: 'account', logged_in: true }) }) }),
        }),
    };
    const row = listPageChallenges(document, angular, 'account')?.[0];
    if (!row) throw new Error('fixture challenge missing');
    const control = document.querySelector('.action-button')!;
    const click = jest.fn();
    control.addEventListener('click', click);
    control.classList.add('disable');
    expect(openPageChallenge(document, angular, 'account', row)).toBe(false);
    control.classList.remove('disable');
    const action = document.querySelector('app-active-challenge-action-button-component')!;
    action.parentElement!.append(action.cloneNode(true));
    expect(openPageChallenge(document, angular, 'account', row)).toBe(false);
    action.parentElement!.lastElementChild!.remove();
    control.remove();
    expect(openPageChallenge(document, angular, 'account', row)).toBe(false);
    expect(click).not.toHaveBeenCalled();
});

test('blocks selection if a photo control is hidden or the ballot changes', async () => {
    const { angular, modal, controller } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const photo = modal.querySelector('.modal-vote__photo')!;
    photo.setAttribute('hidden', '');
    expect(
        await submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).toBe('blocked');
    photo.removeAttribute('hidden');
    controller.photosBank = [];
    expect(
        await submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).toBe('blocked');
});

test('rejects duplicate ballot tokens without selecting', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const click = jest.fn();
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', click);
    expect(
        await submitPageBallot(
            document,
            angular,
            ballot,
            ['photo-1', 'photo-1'],
            () => false,
            new AbortController().signal,
        ),
    ).toBe('blocked');
    expect(click).not.toHaveBeenCalled();
});

test.each([
    [
        'different member',
        (f: ReturnType<typeof fixture>) => {
            f.controller.member.id = 'other';
        },
    ],
    [
        'signed out member',
        (f: ReturnType<typeof fixture>) => {
            f.controller.member.logged_in = false;
        },
    ],
    [
        'different challenge',
        (f: ReturnType<typeof fixture>) => {
            f.controller.data.challenge.id = 'other';
        },
    ],
    [
        'wrong mode',
        (f: ReturnType<typeof fixture>) => {
            f.controller.mode = 'guru_pick';
        },
    ],
    [
        'busy',
        (f: ReturnType<typeof fixture>) => {
            f.controller.busy = true;
        },
    ],
    [
        'wrong state',
        (f: ReturnType<typeof fixture>) => {
            f.controller.state = 'message';
        },
    ],
    [
        'negative exposure',
        (f: ReturnType<typeof fixture>) => {
            f.controller.initialExposureFactor = -1;
        },
    ],
    [
        'exposure over 100',
        (f: ReturnType<typeof fixture>) => {
            f.controller.initialExposureFactor = 101;
        },
    ],
    [
        'nonfinite exposure',
        (f: ReturnType<typeof fixture>) => {
            f.controller.initialExposureFactor = NaN;
        },
    ],
    [
        'changed exposure',
        (f: ReturnType<typeof fixture>) => {
            f.controller.exposure.exposure_factor = 19;
        },
    ],
    [
        'zero contribution',
        (f: ReturnType<typeof fixture>) => {
            f.controller.exposure.vote_ratio = 0;
        },
    ],
    [
        'no vote limit',
        (f: ReturnType<typeof fixture>) => {
            f.controller.voteLimit = 0;
        },
    ],
    [
        'fractional vote limit',
        (f: ReturnType<typeof fixture>) => {
            f.controller.voteLimit = 1.5;
        },
    ],
    [
        'already voted',
        (f: ReturnType<typeof fixture>) => {
            f.controller.voted['photo-1'] = 'photo-1';
        },
    ],
    [
        'empty token',
        (f: ReturnType<typeof fixture>) => {
            f.controller.photos[0].token = '';
        },
    ],
    [
        'selected photo',
        (f: ReturnType<typeof fixture>) => {
            f.controller.photos[0].voted = true;
        },
    ],
])('rejects ballot data with %s', (_label, change) => {
    const f = fixture();
    change(f);
    expect(readPageBallot(document, f.angular, 'account')).toBeNull();
});

test('rejects missing and multiple modal elements', () => {
    const { modal, angular } = fixture();
    document.body.append(modal.cloneNode(true));
    expect(readPageBallot(document, angular, 'account')).toBeNull();
    document.body.replaceChildren();
    expect(readPageBallot(document, angular, 'account')).toBeNull();
});

test('refuses an unavailable current account service', () => {
    const { angular } = fixture();
    const unavailable: SiteAngular = { element: () => ({ controller: () => null, injector: () => undefined }) };
    expect(readPageAccount(document, unavailable)).toBeNull();
    const broken: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => {
                throw new Error('unavailable');
            },
        }),
    };
    expect(readPageAccount(document, broken)).toBeNull();
    expect(readPageAccount(document, angular)).toBe('account');
});

test('a missing Done control leaves a confirmed partial ballot open', async () => {
    const { angular, modal } = fixture();
    modal.querySelector('[ng-click="$ctrl.exposureNotFullDoneVoting()"]')!.remove();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('confirmed');
    expect(modal.isConnected).toBe(true);
});

test('a second ballot is blocked while a dispatch is in flight', async () => {
    const { angular } = fixture(false, true);
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const abort = new AbortController();
    const result = submitPageBallot(document, angular, ballot, ['photo-1'], () => false, abort.signal);
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
    abort.abort();
    await expect(result).resolves.toBe('uncertain');
});

test('does not open a Vote control while another dialog is visible', () => {
    document.body.innerHTML =
        '<ng1-challenges-joined><challenges-item><app-active-challenge-action-button-component [type]="$ctrl.ActiveChallengeActionButtonType.VOTE"><div class="action-button"><i class="icon-voting"></i></div></app-active-challenge-action-button-component></challenges-item></ng1-challenges-joined><div role="dialog"></div>';
    const controller = {
        challenge: {
            id: 'c',
            title: 'Title',
            type: 'flash',
            start_time: new Date(1000),
            close_time: new Date(2000),
            entries: 1,
            players: 2,
            member: { ranking: { exposure: { exposure_factor: 50 } } },
        },
    };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ id: 'account', logged_in: true }) }) }),
        }),
    };
    const row = listPageChallenges(document, angular, 'account')?.[0];
    if (!row) throw new Error('fixture challenge missing');
    expect(openPageChallenge(document, angular, 'account', row)).toBe(false);
});

test('enters only the ready greeting for the intended account and challenge', () => {
    const { angular, modal, controller } = fixture();
    const greeting = document.createElement('div');
    greeting.setAttribute('ng-click', '$ctrl.hideGreetingMessage()');
    modal.append(greeting);
    Object.assign(controller, { state: 'greeting', votingStartIn: false });
    const click = jest.fn(() => {
        controller.state = 'photos';
    });
    greeting.addEventListener('click', click);
    expect(enterPageBallot(document, angular, 'other', 'challenge')).toBe(false);
    expect(enterPageBallot(document, angular, 'account', 'other')).toBe(false);
    Object.assign(controller, { votingStartIn: true });
    expect(enterPageBallot(document, angular, 'account', 'challenge')).toBe(false);
    Object.assign(controller, { votingStartIn: false });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    expect(enterPageBallot(document, angular, 'account', 'challenge')).toBe(false);
    dialog.remove();
    expect(click).not.toHaveBeenCalled();
    expect(enterPageBallot(document, angular, 'account', 'challenge')).toBe(true);
    expect(controller.state).toBe('photos');
});

test('marks an unanswered dispatch uncertain after the timeout', async () => {
    jest.useFakeTimers();
    try {
        const { angular } = fixture(false, true);
        const ballot = readPageBallot(document, angular, 'account');
        if (!ballot) throw new Error('fixture ballot missing');
        const result = submitPageBallot(
            document,
            angular,
            ballot,
            ['photo-1'],
            () => false,
            new AbortController().signal,
        );
        jest.advanceTimersByTime(30000);
        await expect(result).resolves.toBe('uncertain');
    } finally {
        jest.useRealTimers();
    }
});

test('blocks a ballot with no selection, a pre-aborted run, or an unknown photo', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const click = jest.fn();
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', click);
    const abort = new AbortController();
    abort.abort();
    expect(await submitPageBallot(document, angular, ballot, [], () => false, new AbortController().signal)).toBe(
        'blocked',
    );
    expect(await submitPageBallot(document, angular, ballot, ['photo-1'], () => false, abort.signal)).toBe('blocked');
    expect(
        await submitPageBallot(document, angular, ballot, ['unknown'], () => false, new AbortController().signal),
    ).toBe('blocked');
    expect(click).not.toHaveBeenCalled();
});

test('fails closed outside the challenge page and when the injector throws', () => {
    const { angular } = fixture();
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    const broken: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => {
                throw new Error('unavailable');
            },
        }),
    };
    expect(readPageAccount(document, broken)).toBeNull();
});

test('current account lookup supports numeric identities and fails closed on service errors', () => {
    const { modal } = fixture();
    const numeric: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ id: 12, logged_in: true }) }) }),
        }),
    };
    expect(readPageAccount(document, numeric)).toBe('12');
    const broken: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({
                get: () => ({
                    getCurrentMember: () => {
                        throw new Error('unavailable');
                    },
                }),
            }),
        }),
    };
    expect(readPageAccount(document, broken)).toBeNull();
    modal.remove();
    expect(readPageAccount(document, numeric)).toBeNull();
    document.body.innerHTML = '<ng1-challenges-joined></ng1-challenges-joined>';
    expect(readPageAccount(document, numeric)).toBe('12');
});

test('recognizes the ballot dialog wrapper without treating it as an obstruction', () => {
    const { modal } = fixture();
    const wrapper = document.createElement('md-dialog');
    modal.replaceWith(wrapper);
    wrapper.append(modal);
    expect(pageVerificationOrObstruction(document, modal)).toBe(false);
    const detachedDocument = document.implementation.createHTMLDocument('detached');
    expect(pageVerificationOrObstruction(detachedDocument, modal)).toBe(true);
    const query = jest.spyOn(document, 'querySelectorAll').mockImplementation(() => {
        throw new Error('unavailable');
    });
    expect(pageVerificationOrObstruction(document, modal)).toBe(true);
    query.mockRestore();
});

test('rejects a missing controller or greeting control', () => {
    const { angular, controller } = fixture();
    const missing: SiteAngular = { element: () => ({ controller: () => null, injector: () => undefined }) };
    expect(readPageBallot(document, missing, 'account')).toBeNull();
    Object.assign(controller, { state: 'greeting', votingStartIn: false });
    expect(enterPageBallot(document, angular, 'account', 'challenge')).toBe(false);
    document.body.replaceChildren();
    expect(enterPageBallot(document, angular, 'account', 'challenge')).toBe(false);
});

test.each(['missing card', 'missing control', 'duplicate card'])('blocks %s before dispatch', async (kind) => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const card = modal.querySelector('.modal-vote__photo')!;
    if (kind === 'missing card') card.remove();
    if (kind === 'missing control') card.querySelector('.modal-vote__photo__vote--s--')!.remove();
    if (kind === 'duplicate card') modal.append(card.cloneNode(true));
    const submit = jest.fn();
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', submit);
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
    expect(submit).not.toHaveBeenCalled();
});

test.each(['missing event source', 'missing observable', 'throwing observable'])(
    'blocks %s before selecting',
    async (kind) => {
        const { angular, modal, controller } = fixture();
        const ballot = readPageBallot(document, angular, 'account');
        if (!ballot) throw new Error('fixture ballot missing');
        if (kind === 'missing event source') Object.assign(controller, { mediatorService: {} });
        if (kind === 'missing observable') Object.assign(controller, { mediatorService: { on: () => ({}) } });
        if (kind === 'throwing observable')
            Object.assign(controller, {
                mediatorService: {
                    on: () => {
                        throw new Error('unavailable');
                    },
                },
            });
        const click = jest.fn();
        modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', click);
        await expect(
            submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
        ).resolves.toBe('blocked');
        expect(click).not.toHaveBeenCalled();
    },
);

test('blocks when the ballot changes during selection', async () => {
    const { angular, controller, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', () => {
        controller.photosBank = [];
    });
    const submit = jest.fn();
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', submit);
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
    expect(submit).not.toHaveBeenCalled();
});

test('blocks a missing submit control after selection', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    modal.querySelector('.modal-vote__submit--s--')!.remove();
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
});

test('blocks when the site event subscription cannot be installed', async () => {
    const { angular, controller, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    Object.assign(controller, {
        mediatorService: {
            on: () => ({
                subscribe: () => {
                    throw new Error('unavailable');
                },
            }),
        },
    });
    const submit = jest.fn();
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', submit);
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
    expect(submit).not.toHaveBeenCalled();
});

test('reports uncertain when the submit control throws after dispatch begins', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const action = modal.querySelector<HTMLElement>('.modal-vote__submit--s--');
    if (!action) throw new Error('fixture action missing');
    jest.spyOn(action, 'click').mockImplementation(() => {
        throw new Error('unavailable');
    });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('uncertain');
});

test('lists a mobile challenge and rejects a duplicate challenge row', () => {
    document.body.innerHTML =
        '<ng1-challenges-joined><challenges-item-mobile></challenges-item-mobile></ng1-challenges-joined>';
    const controller = {
        challenge: {
            id: 2,
            title: 'Title',
            type: 'flash',
            start_time: new Date(1000),
            close_time: new Date(2000),
            entries: 1,
            players: 2,
            member: { ranking: { exposure: { exposure_factor: 50 } } },
        },
    };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ id: 'account', logged_in: true }) }) }),
        }),
    };
    expect(listPageChallenges(document, angular, 'account')?.[0].id).toBe('2');
    const page = document.querySelector('ng1-challenges-joined')!;
    page.append(page.firstElementChild!.cloneNode());
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
});

test('uses the existing page injector when the modal does not inherit it', () => {
    const { modal } = fixture();
    const page = document.createElement('ng1-challenges-joined');
    document.body.append(page);
    const angular: SiteAngular = {
        element: (element) => ({
            controller: () => null,
            injector: () =>
                element === modal
                    ? undefined
                    : { get: () => ({ getCurrentMember: () => ({ id: 'account', logged_in: true }) }) },
        }),
    };
    expect(readPageAccount(document, angular)).toBe('account');
    page.remove();
    expect(readPageAccount(document, angular)).toBeNull();
});

test('rejects multiple modals and invalid account identifiers', () => {
    const { modal } = fixture();
    document.body.append(modal.cloneNode(true));
    const angular: SiteAngular = {
        element: () => ({
            controller: () => null,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ id: NaN, logged_in: true }) }) }),
        }),
    };
    expect(readPageAccount(document, angular)).toBeNull();
    document.body.lastElementChild!.remove();
    expect(readPageAccount(document, angular)).toBeNull();
});

test('blocks when verification appears immediately before selection', async () => {
    const { angular } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    let checks = 0;
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => ++checks > 1, new AbortController().signal),
    ).resolves.toBe('blocked');
});

test('blocks further selection once the full-exposure message appears', async () => {
    const { angular, controller, modal } = fixture(true);
    controller.photos.push({ token: 'photo-2', voted: false });
    const card = modal.querySelector('.modal-vote__photo')!.cloneNode(true) as Element;
    card.querySelector('[data-gstoken]')!.setAttribute('data-gstoken', 'photo-2');
    modal.append(card);
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const click = jest.fn();
    card.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', click);
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1', 'photo-2'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
    expect(click).not.toHaveBeenCalled();
});

test('blocks an unexpected state after selecting', async () => {
    const { angular, controller, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', () => {
        controller.state = 'greeting';
    });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
});

test('blocks a subscription without a way to unsubscribe', async () => {
    const { angular, controller } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    Object.assign(controller, { mediatorService: { on: () => ({ subscribe: () => null }) } });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
});

test('an event subscription cleanup failure produces an uncertain result', async () => {
    const { angular, controller } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const on = controller.mediatorService.on;
    controller.mediatorService.on = () => ({
        subscribe: (callback) => {
            on().subscribe(callback);
            return {
                unsubscribe: () => {
                    throw new Error('unavailable');
                },
            };
        },
    });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('uncertain');
});

test('account lookup failure after dispatch produces an uncertain result', async () => {
    const { angular, modal, member } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', () => {
        Object.defineProperty(member, 'id', {
            get: () => {
                throw new Error('unavailable');
            },
        });
    });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('uncertain');
});

test('rejects a malformed challenge controller and exposure', () => {
    document.body.innerHTML = '<ng1-challenges-joined><challenges-item></challenges-item></ng1-challenges-joined>';
    const controller = {
        challenge: {
            id: 'c',
            title: 'Title',
            type: 'flash',
            start_time: new Date(1000),
            close_time: new Date(2000),
            entries: 1,
            players: 2,
            member: { ranking: { exposure: { exposure_factor: 50 } } },
        },
    };
    const angular: SiteAngular = {
        element: () => ({
            controller: () => controller,
            injector: () => ({ get: () => ({ getCurrentMember: () => ({ id: 'account', logged_in: true }) }) }),
        }),
    };
    Object.assign(controller.challenge, { start_time: 'bad' });
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    Object.assign(controller.challenge, { start_time: new Date(1000), close_time: 'bad' });
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    Object.assign(controller.challenge, { close_time: new Date(2000), member: {} });
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
    Object.assign(controller, { challenge: null });
    expect(listPageChallenges(document, angular, 'account')).toBeNull();
});

test('blocks if selected ballot data disappears before submit', async () => {
    const { angular, controller, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', () => {
        Object.assign(controller, { voted: null });
    });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('blocked');
});

test('marks a real-user interruption uncertain while a ballot is settling', async () => {
    const { angular, confirm, modal } = fixture(false, true);
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const spy = jest.spyOn(document, 'addEventListener');
    const abort = new AbortController();
    const result = submitPageBallot(document, angular, ballot, ['photo-1'], () => false, abort.signal);
    const listener = spy.mock.calls.find(([name]) => name === 'keydown')?.[1];
    if (typeof listener !== 'function') throw new Error('fixture listener missing');
    listener(invalid<Event>({ isTrusted: true }));
    confirm();
    await expect(result).resolves.toBe('uncertain');
    expect(modal.isConnected).toBe(true);
    spy.mockRestore();
});

test('a late success after an abort does not change the uncertain result', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const abort = new AbortController();
    modal.querySelector('.modal-vote__submit--s--')!.addEventListener('click', () => abort.abort());
    await expect(submitPageBallot(document, angular, ballot, ['photo-1'], () => false, abort.signal)).resolves.toBe(
        'uncertain',
    );
});

test('a selection control exception fails closed as uncertain', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const control = modal.querySelector<HTMLElement>('.modal-vote__photo__vote--s--');
    if (!control) throw new Error('fixture control missing');
    jest.spyOn(control, 'click').mockImplementation(() => {
        throw new Error('unavailable');
    });
    await expect(
        submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
    ).resolves.toBe('uncertain');
});

test('blocks selection if the document loses its window', async () => {
    const { angular } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const view = document.defaultView;
    const spy = jest
        .spyOn(document, 'defaultView', 'get')
        .mockReturnValueOnce(view)
        .mockReturnValueOnce(view)
        .mockReturnValue(null);
    try {
        await expect(
            submitPageBallot(document, angular, ballot, ['photo-1'], () => false, new AbortController().signal),
        ).resolves.toBe('blocked');
    } finally {
        spy.mockRestore();
    }
});

test('blocks when verification state cannot be read', async () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('fixture ballot missing');
    const click = jest.fn();
    modal.querySelector('.modal-vote__photo__vote--s--')!.addEventListener('click', click);
    await expect(
        submitPageBallot(
            document,
            angular,
            ballot,
            ['photo-1'],
            () => {
                throw new Error('unavailable');
            },
            new AbortController().signal,
        ),
    ).resolves.toBe('blocked');
    expect(click).not.toHaveBeenCalled();
});

test('does not close a ballot when its close control is hidden or duplicated', () => {
    const { angular, modal } = fixture();
    const ballot = readPageBallot(document, angular, 'account');
    if (!ballot) throw new Error('Missing fixture ballot');
    const close = document.createElement('button');
    close.className = 'modal-vote__close';
    close.setAttribute('ng-click', '$ctrl.close()');
    close.hidden = true;
    modal.append(close);
    expect(closeUnselectedPageBallot(document, angular, ballot)).toBe(false);
    close.hidden = false;
    modal.append(close.cloneNode());
    expect(closeUnselectedPageBallot(document, angular, ballot)).toBe(false);
});
