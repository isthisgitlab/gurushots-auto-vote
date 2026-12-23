import type { Challenge, Prize, PrizeTier, RankingEntry, VoteImage } from '../../core/types/gurushots';

type SiteElement = {
    controller(name: string): unknown;
    injector(): { get(name: string): unknown } | undefined;
};

export interface SiteAngular {
    element(element: Element): SiteElement;
}

type SiteRecord = Record<string, unknown>;
const ACTIVE_CHALLENGES_HOST = 'ng1-challenges-joined';

export interface PageBallot {
    accountId: string;
    challengeId: string;
    exposure: number;
    voteLimit: number;
    images: VoteImage[];
    modal: Element;
    controller: SiteRecord;
    photos: unknown[];
    photosBank: unknown[];
}

const record = (value: unknown): value is SiteRecord => typeof value === 'object' && value !== null;
const id = (value: unknown): string | null =>
    typeof value === 'string' && value.length > 0
        ? value
        : typeof value === 'number' && Number.isFinite(value)
          ? String(value)
          : null;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const memberService = (value: unknown): value is { getCurrentMember(): unknown } =>
    record(value) && typeof value.getCurrentMember === 'function';
const eventSource = (value: unknown): value is { on(key: number): unknown } =>
    record(value) && typeof value.on === 'function';
const observableSource = (value: unknown): value is { subscribe(callback: () => void): unknown } =>
    record(value) && typeof value.subscribe === 'function';
const subscriptionHandle = (value: unknown): value is { unsubscribe(): void } =>
    record(value) && typeof value.unsubscribe === 'function';

function visible(doc: Document, candidate: Element): boolean {
    if (!doc.defaultView || !candidate.isConnected) return false;
    let element: Element | null = candidate;
    while (element) {
        const style = doc.defaultView.getComputedStyle(element);
        if (
            element.hasAttribute('hidden') ||
            element.getAttribute('aria-hidden') === 'true' ||
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            style.opacity === '0'
        )
            return false;
        element = element.parentElement;
    }
    return true;
}

function existingMemberService(angular: SiteAngular, element: Element): { getCurrentMember(): unknown } | null {
    try {
        const pages = element.ownerDocument.querySelectorAll(ACTIVE_CHALLENGES_HOST);
        const injector =
            angular.element(element).injector() ??
            (pages.length === 1 ? angular.element(pages[0]).injector() : undefined);
        const service = injector?.get('MemberService');
        return memberService(service) ? service : null;
    } catch {
        return null;
    }
}

function account(angular: SiteAngular, modal: Element): string | null {
    try {
        const service = existingMemberService(angular, modal);
        if (!service) return null;
        const member: unknown = service.getCurrentMember();
        return record(member) && member.logged_in === true ? id(member.id) : null;
    } catch {
        return null;
    }
}

export function readPageAccount(doc: Document, angular: SiteAngular): string | null {
    const modals = doc.querySelectorAll('modal-vote');
    if (modals.length > 1) return null;
    if (modals.length === 1) return account(angular, modals[0]);
    const pages = doc.querySelectorAll(ACTIVE_CHALLENGES_HOST);
    return pages.length === 1 ? account(angular, pages[0]) : null;
}

export function pageVerificationOrObstruction(doc: Document, modal: Element): boolean {
    try {
        if (!doc.defaultView) return true;
        const candidates = doc.querySelectorAll(
            'md-dialog, [role="dialog"], .modal-dialog, .cdk-overlay-pane, iframe[src*="recaptcha/api2/bframe"], iframe[src*="hcaptcha.com/captcha"], iframe[title*="challenge" i]',
        );
        for (const candidate of candidates) {
            if (candidate === modal || candidate.contains(modal)) continue;
            if (visible(doc, candidate)) return true;
        }
        return false;
    } catch {
        return true;
    }
}

function ballotController(angular: SiteAngular, modal: Element): SiteRecord | null {
    const controller = angular.element(modal).controller('modalVote');
    return record(controller) ? controller : null;
}

export function enterPageBallot(
    doc: Document,
    angular: SiteAngular,
    runAccountId: string,
    challengeId: string,
): boolean {
    const modals = doc.querySelectorAll('modal-vote');
    if (modals.length !== 1) return false;
    const modal = modals[0];
    const controller = ballotController(angular, modal);
    if (
        !controller ||
        !record(controller.member) ||
        controller.member.logged_in !== true ||
        id(controller.member.id) !== runAccountId ||
        account(angular, modal) !== runAccountId ||
        !record(controller.challenge) ||
        id(controller.challenge.id) !== challengeId ||
        !record(controller.data) ||
        !record(controller.data.challenge) ||
        id(controller.data.challenge.id) !== challengeId ||
        controller.busy !== false ||
        controller.votingStartIn !== false ||
        controller.state !== 'greeting' ||
        controller.mode !== 'member_joined' ||
        pageVerificationOrObstruction(doc, modal)
    )
        return false;
    const controls = modal.querySelectorAll('[ng-click="$ctrl.hideGreetingMessage()"]');
    if (controls.length !== 1 || !(controls[0] instanceof HTMLElement) || !visible(doc, controls[0])) return false;
    controls[0].click();
    return true;
}

export function readPageBallot(doc: Document, angular: SiteAngular, runAccountId: string): PageBallot | null {
    const modals = doc.querySelectorAll('modal-vote');
    if (modals.length !== 1) return null;
    const modal = modals[0];
    const controller = ballotController(angular, modal);
    if (!controller || !record(controller.member) || !record(controller.challenge) || !record(controller.data))
        return null;
    const accountId = account(angular, modal);
    const challengeId = id(controller.challenge.id);
    if (
        !accountId ||
        accountId !== runAccountId ||
        accountId !== id(controller.member.id) ||
        controller.member.logged_in !== true ||
        !challengeId ||
        !record(controller.data.challenge) ||
        challengeId !== id(controller.data.challenge.id) ||
        controller.mode !== 'member_joined' ||
        controller.busy !== false ||
        controller.state !== 'photos' ||
        !record(controller.exposure) ||
        !finite(controller.initialExposureFactor) ||
        controller.initialExposureFactor < 0 ||
        controller.initialExposureFactor > 100 ||
        !finite(controller.exposure.exposure_factor) ||
        controller.exposure.exposure_factor !== controller.initialExposureFactor ||
        !finite(controller.exposure.vote_ratio) ||
        controller.exposure.vote_ratio <= 0 ||
        !finite(controller.voteLimit) ||
        !Number.isInteger(controller.voteLimit) ||
        controller.voteLimit < 1 ||
        !Array.isArray(controller.photos) ||
        !Array.isArray(controller.photosBank) ||
        !record(controller.voted) ||
        Object.keys(controller.voted).length !== 0
    )
        return null;
    const images: VoteImage[] = [];
    for (const photo of controller.photos) {
        if (!record(photo) || typeof photo.token !== 'string' || !photo.token || photo.voted === true) return null;
        images.push({ id: photo.token, ratio: controller.exposure.vote_ratio });
    }
    return {
        accountId,
        challengeId,
        exposure: controller.initialExposureFactor,
        voteLimit: controller.voteLimit,
        images,
        modal,
        controller,
        photos: controller.photos,
        photosBank: controller.photosBank,
    };
}

export type PageSubmission = 'confirmed' | 'blocked' | 'uncertain';

let submitting = false;

function selected(controller: SiteRecord, ids: string[]): boolean {
    if (!record(controller.voted)) return false;
    const votes = controller.voted;
    const keys = Object.keys(votes);
    return keys.length === ids.length && ids.every((token) => keys.includes(token) && votes[token] === token);
}

function selectionControl(modal: Element, token: string): HTMLElement | null {
    const cards = [...modal.querySelectorAll('.modal-vote__photo')].filter((card) =>
        [...card.querySelectorAll('[data-gstoken]')].some((image) => image.getAttribute('data-gstoken') === token),
    );
    if (cards.length !== 1) return null;
    const control = cards[0].querySelector('.modal-vote__photo__vote--s--');
    return control instanceof HTMLElement ? control : null;
}

/** Close the ballot opened for this read only while it has no selected photos. */
export function closeUnselectedPageBallot(doc: Document, angular: SiteAngular, ballot: PageBallot): boolean {
    const fresh = readPageBallot(doc, angular, ballot.accountId);
    if (
        fresh?.modal !== ballot.modal ||
        fresh.controller !== ballot.controller ||
        fresh.challengeId !== ballot.challengeId ||
        !selected(fresh.controller, []) ||
        fresh.controller.busy !== false ||
        pageVerificationOrObstruction(doc, fresh.modal)
    )
        return false;
    const controls = fresh.modal.querySelectorAll('.modal-vote__close[ng-click="$ctrl.close()"]');
    const close = controls[0];
    if (controls.length !== 1 || !(close instanceof HTMLElement) || !visible(doc, close)) return false;
    close.click();
    return true;
}

/** The caller must persist its pending marker before calling this function. */
export async function submitPageBallot(
    doc: Document,
    angular: SiteAngular,
    ballot: PageBallot,
    ids: string[],
    verificationVisible: () => boolean,
    signal: AbortSignal,
): Promise<PageSubmission> {
    const obstructed = (): boolean => {
        try {
            return pageVerificationOrObstruction(doc, ballot.modal) || verificationVisible();
        } catch {
            return true;
        }
    };
    if (
        submitting ||
        signal.aborted ||
        ids.length === 0 ||
        ids.length > ballot.voteLimit ||
        new Set(ids).size !== ids.length
    )
        return 'blocked';
    const fresh = readPageBallot(doc, angular, ballot.accountId);
    if (
        !fresh ||
        fresh.modal !== ballot.modal ||
        fresh.controller !== ballot.controller ||
        fresh.photos !== ballot.photos ||
        fresh.photosBank !== ballot.photosBank ||
        fresh.challengeId !== ballot.challengeId ||
        fresh.exposure !== ballot.exposure ||
        fresh.voteLimit !== ballot.voteLimit ||
        fresh.images.length !== ballot.images.length ||
        fresh.images.some(
            (image, index) => image.id !== ballot.images[index]?.id || image.ratio !== ballot.images[index]?.ratio,
        ) ||
        ids.some((token) => !fresh.images.some((image) => image.id === token)) ||
        obstructed()
    )
        return 'blocked';
    const service = existingMemberService(angular, ballot.modal);
    const mediator = ballot.controller.mediatorService;
    if (!memberService(service) || !eventSource(mediator)) return 'blocked';
    let observable: unknown;
    try {
        observable = mediator.on(18);
    } catch {
        return 'blocked';
    }
    if (!observableSource(observable)) return 'blocked';
    const getCurrentMember = service.getCurrentMember.bind(service);
    const subscribe = observable.subscribe.bind(observable);
    submitting = true;
    let dispatched = false;
    let interrupted = false;
    const onUserInput = (event: Event): void => {
        if (event.isTrusted) interrupted = true;
    };
    doc.addEventListener('click', onUserInput, true);
    doc.addEventListener('keydown', onUserInput, true);
    try {
        for (const [index, token] of ids.entries()) {
            if (signal.aborted || interrupted || obstructed() || account(angular, ballot.modal) !== ballot.accountId)
                return 'blocked';
            const control = selectionControl(ballot.modal, token);
            if (!control || !visible(doc, control)) return 'blocked';
            control.click();
            if (index < ids.length - 1 && ballot.controller.state !== 'photos') return 'blocked';
        }
        const controller = ballot.controller;
        if (
            signal.aborted ||
            interrupted ||
            obstructed() ||
            !ballot.modal.isConnected ||
            ballotController(angular, ballot.modal) !== controller ||
            account(angular, ballot.modal) !== ballot.accountId ||
            !record(controller.member) ||
            controller.member.logged_in !== true ||
            id(controller.member.id) !== ballot.accountId ||
            !record(controller.challenge) ||
            id(controller.challenge.id) !== ballot.challengeId ||
            !record(controller.data) ||
            !record(controller.data.challenge) ||
            id(controller.data.challenge.id) !== ballot.challengeId ||
            controller.photos !== ballot.photos ||
            controller.photosBank !== ballot.photosBank ||
            !selected(controller, ids)
        )
            return 'blocked';
        const full =
            controller.state === 'message' &&
            record(controller.exposure) &&
            controller.exposure.exposure_factor === 100;
        if (!full && controller.state !== 'photos') return 'blocked';
        const action = ballot.modal.querySelector(
            full ? '[ng-click="$ctrl.exposureFullDoneVoting()"]' : '.modal-vote__submit--s--',
        );
        if (!(action instanceof HTMLElement) || !visible(doc, action)) return 'blocked';
        return await new Promise<PageSubmission>((resolve) => {
            let done = false;
            const subscription: { value: unknown } = { value: null };
            const finish = (result: PageSubmission): void => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                signal.removeEventListener('abort', markUncertainOnAbort);
                try {
                    if (subscriptionHandle(subscription.value)) subscription.value.unsubscribe();
                } catch {
                    result = 'uncertain';
                }
                resolve(result);
            };
            const markUncertainOnAbort = (): void => finish('uncertain');
            const timer = setTimeout(() => finish('uncertain'), 30000);
            signal.addEventListener('abort', markUncertainOnAbort, { once: true });
            try {
                subscription.value = subscribe(() => {
                    const exactBallot = selected(controller, ids);
                    queueMicrotask(() => {
                        try {
                            const member: unknown = getCurrentMember();
                            const sameAccount =
                                record(member) && member.logged_in === true && id(member.id) === ballot.accountId;
                            const sameChallenge =
                                record(controller.challenge) &&
                                id(controller.challenge.id) === ballot.challengeId &&
                                record(controller.data) &&
                                record(controller.data.challenge) &&
                                id(controller.data.challenge.id) === ballot.challengeId;
                            const modals = doc.querySelectorAll('modal-vote');
                            const successState = full
                                ? !ballot.modal.isConnected && modals.length === 0
                                : controller.state === 'message' &&
                                  ballot.modal.isConnected &&
                                  modals.length === 1 &&
                                  modals[0] === ballot.modal;
                            const unchangedModal =
                                !ballot.modal.isConnected || ballotController(angular, ballot.modal) === controller;
                            const confirmed =
                                dispatched &&
                                exactBallot &&
                                !interrupted &&
                                !signal.aborted &&
                                !obstructed() &&
                                sameAccount &&
                                sameChallenge &&
                                unchangedModal &&
                                controller.photos === ballot.photos &&
                                controller.photosBank === ballot.photosBank &&
                                record(controller.voted) &&
                                Object.keys(controller.voted).length === 0 &&
                                controller.busy === false &&
                                successState;
                            if (confirmed && !full) {
                                const done = ballot.modal.querySelectorAll(
                                    '[ng-click="$ctrl.exposureNotFullDoneVoting()"]',
                                );
                                if (done.length === 1 && done[0] instanceof HTMLElement && visible(doc, done[0]))
                                    done[0].click();
                            }
                            finish(confirmed ? 'confirmed' : 'uncertain');
                        } catch {
                            finish('uncertain');
                        }
                    });
                });
            } catch {
                finish('blocked');
                return;
            }
            if (!subscriptionHandle(subscription.value)) {
                finish('blocked');
                return;
            }
            try {
                dispatched = true;
                action.click();
            } catch {
                finish('uncertain');
            }
        });
    } catch {
        return 'uncertain';
    } finally {
        doc.removeEventListener('click', onUserInput, true);
        doc.removeEventListener('keydown', onUserInput, true);
        submitting = false;
    }
}

export interface PageChallenge extends Challenge {
    id: string;
    title: string;
    type: string;
    start_time: number;
    close_time: number;
    entries: number;
    players: number;
    member: NonNullable<Challenge['member']> & { ranking: { exposure: { exposure_factor: number } } };
    row: Element;
    controller: SiteRecord;
}

function fields<K extends string, V>(
    source: SiteRecord,
    names: readonly K[],
    valid: (value: unknown) => value is V,
): Partial<Record<K, V>> {
    const result: Partial<Record<K, V>> = {};
    for (const name of names) if (valid(source[name])) result[name] = source[name];
    return result;
}

const text = (value: unknown): value is string => typeof value === 'string';
const bool = (value: unknown): value is boolean => typeof value === 'boolean';

function pageEntry(value: unknown): RankingEntry | null {
    if (!record(value)) return null;
    const entryId = id(value.id);
    if (!entryId) return null;
    for (const flag of ['boosted', 'boosting', 'turbo', 'guru_pick'] as const)
        if (value[flag] != null && !bool(value[flag])) return null;
    return {
        id: entryId,
        ...fields(value, ['member_id'] as const, text),
        ...fields(value, ['votes', 'rank', 'views', 'boost'] as const, finite),
        ...fields(value, ['adult', 'boosted', 'boosting', 'turbo', 'guru_pick'] as const, bool),
    };
}

function pagePrizes(value: unknown): Prize[] | undefined {
    if (!Array.isArray(value) || !value.every(record)) return undefined;
    return value.map((prize) => ({
        ...fields(prize, ['type'] as const, text),
        ...fields(prize, ['amount'] as const, finite),
    }));
}

function pagePrizeTiers(value: unknown): PrizeTier[] | undefined {
    if (!Array.isArray(value) || !value.every(record)) return undefined;
    return value.map((tier) => {
        const rank = record(tier.rank) ? tier.rank : null;
        const prizes = pagePrizes(tier.prizes);
        return {
            ...fields(tier, ['title'] as const, text),
            ...(rank
                ? {
                      rank: {
                          ...fields(rank, ['type'] as const, text),
                          ...fields(rank, ['min_rank', 'max_rank'] as const, finite),
                      },
                  }
                : {}),
            ...(prizes ? { prizes } : {}),
        };
    });
}

function projectChallenge(
    challenge: SiteRecord,
    start: unknown,
    close: unknown,
): Omit<PageChallenge, 'row' | 'controller'> | null {
    if (!record(challenge.member) || !record(challenge.member.ranking) || !record(challenge.member.ranking.exposure))
        return null;
    const exposure = challenge.member.ranking.exposure.exposure_factor;
    const member = challenge.member;
    const ranking = challenge.member.ranking;
    const exposureData = challenge.member.ranking.exposure;
    const challengeId = id(challenge.id);
    if (
        !challengeId ||
        typeof challenge.title !== 'string' ||
        !challenge.title ||
        typeof challenge.type !== 'string' ||
        !finite(start) ||
        !finite(close) ||
        close <= start ||
        !finite(challenge.entries) ||
        !Number.isInteger(challenge.entries) ||
        challenge.entries < 0 ||
        !finite(challenge.players) ||
        !Number.isInteger(challenge.players) ||
        challenge.players < 0 ||
        !finite(exposure) ||
        exposure < 0 ||
        exposure > 100
    )
        return null;
    const entries: RankingEntry[] = [];
    if (ranking.entries != null) {
        if (!Array.isArray(ranking.entries)) return null;
        for (const item of ranking.entries) {
            const entry = pageEntry(item);
            if (!entry || entries.some((existing) => existing.id === entry.id)) return null;
            entries.push(entry);
        }
    }
    if (member.boost != null && !record(member.boost)) return null;
    if (member.turbo != null && !record(member.turbo)) return null;
    const boost = record(member.boost) ? member.boost : null;
    const turbo = record(member.turbo) ? member.turbo : null;
    if (boost?.timeout != null && (!finite(boost.timeout) || boost.timeout < 0)) return null;
    if (turbo?.time_to_open != null && (!finite(turbo.time_to_open) || turbo.time_to_open < 0)) return null;
    const total = record(ranking.total) ? ranking.total : {};
    const image = record(challenge.image) ? challenge.image : null;
    const levels = record(challenge.ranking_levels) ? challenge.ranking_levels : null;
    const firstPrizes = pagePrizes(challenge.first_prizes);
    const prizeTiers = pagePrizeTiers(challenge.achievements_and_prizes);
    const rankingLevels: Record<string, number> = {};
    if (levels) for (const [key, value] of Object.entries(levels)) if (finite(value)) rankingLevels[key] = value;
    return {
        id: challengeId,
        title: challenge.title,
        type: challenge.type,
        start_time: start,
        close_time: close,
        entries: challenge.entries,
        players: challenge.players,
        ...fields(challenge, ['url', 'welcome_message', 'status', 'badge'] as const, text),
        ...fields(
            challenge,
            ['max_players', 'votes', 'max_photo_submits', 'prizes_worth', 'join_coins'] as const,
            finite,
        ),
        ...fields(
            challenge,
            [
                'boost_enable',
                'turbo_enable',
                'fill_enable',
                'fill_locked',
                'swap_enable',
                'swap_locked',
                'top_photo_enable',
                'guru_pick_enable',
                'top_photographer_enable',
                'levels_rank_enable',
                'new_ranking_enable',
            ] as const,
            bool,
        ),
        ...(Array.isArray(challenge.tags) && challenge.tags.every(text) ? { tags: [...challenge.tags] } : {}),
        ...(image ? { image: fields(image, ['id', 'member_id'] as const, text) } : {}),
        ...(levels ? { ranking_levels: rankingLevels } : {}),
        ...(firstPrizes ? { first_prizes: firstPrizes } : {}),
        ...(prizeTiers ? { achievements_and_prizes: prizeTiers } : {}),
        member: {
            ...fields(member, ['submit_state'] as const, text),
            ...fields(member, ['time_joined'] as const, finite),
            ...(boost
                ? {
                      boost: {
                          ...fields(boost, ['state'] as const, text),
                          ...fields(boost, ['timeout'] as const, finite),
                      },
                  }
                : {}),
            ...(turbo
                ? {
                      turbo: {
                          ...fields(turbo, ['state', 'mode'] as const, text),
                          ...fields(
                              turbo,
                              ['time_to_open', 'max_selections', 'required_selections', 'turbo_unlock_amount'] as const,
                              finite,
                          ),
                      },
                  }
                : {}),
            ranking: {
                ...(ranking.entries != null ? { entries } : {}),
                exposure: {
                    exposure_factor: exposure,
                    ...fields(exposureData, ['vote_exposure_factor', 'vote_ratio'] as const, finite),
                },
                ...(record(ranking.total)
                    ? {
                          total: {
                              ...fields(
                                  total,
                                  [
                                      'votes',
                                      'rank',
                                      'level',
                                      'level_rank',
                                      'next',
                                      'percent',
                                      'exposure',
                                      'points',
                                      'guru_picks',
                                  ] as const,
                                  finite,
                              ),
                              ...fields(total, ['level_name', 'next_message'] as const, text),
                          },
                      }
                    : {}),
            },
        },
    };
}

export function projectActiveChallenge(value: unknown): Challenge | null {
    return record(value) ? projectChallenge(value, value.start_time, value.close_time) : null;
}

const pageTime = (value: unknown) => (value instanceof Date ? value.getTime() / 1000 : NaN);

export function listPageChallenges(doc: Document, angular: SiteAngular, runAccountId: string): PageChallenge[] | null {
    const pages = doc.querySelectorAll(ACTIVE_CHALLENGES_HOST);
    if (pages.length !== 1 || account(angular, pages[0]) !== runAccountId) return null;
    const rows = [...pages[0].querySelectorAll('challenges-item, challenges-item-mobile')];
    const challenges: PageChallenge[] = [];
    const seenIds = new Set<string>();
    for (const row of rows) {
        const name = row.tagName.toLowerCase() === 'challenges-item' ? 'challengesItem' : 'challengesItemMobile';
        const controller = angular.element(row).controller(name);
        if (!record(controller) || !record(controller.challenge) || account(angular, row) !== runAccountId) return null;
        const { challenge: raw } = controller;
        const challenge = projectChallenge(raw, pageTime(raw.start_time), pageTime(raw.close_time));
        if (!challenge || seenIds.has(challenge.id)) return null;
        seenIds.add(challenge.id);
        challenges.push({ ...challenge, row, controller });
    }
    return challenges;
}

export function openPageChallenge(
    doc: Document,
    angular: SiteAngular,
    runAccountId: string,
    challenge: PageChallenge,
): boolean {
    const current = listPageChallenges(doc, angular, runAccountId);
    const matching = current?.find((item) => item.id === challenge.id);
    if (
        !matching ||
        matching.row !== challenge.row ||
        matching.controller !== challenge.controller ||
        doc.querySelector('modal-vote') ||
        pageVerificationOrObstruction(doc, matching.row)
    )
        return false;
    const actions = [...matching.row.querySelectorAll('app-active-challenge-action-button-component')].filter(
        (element) => element.getAttribute('[type]') === '$ctrl.ActiveChallengeActionButtonType.VOTE',
    );
    if (actions.length !== 1) return false;
    const controls = actions[0].querySelectorAll('.action-button');
    if (
        controls.length !== 1 ||
        !(controls[0] instanceof HTMLElement) ||
        !visible(doc, controls[0]) ||
        !controls[0].querySelector('.icon-voting') ||
        controls[0].classList.contains('disable') ||
        controls[0].classList.contains('gs-p-e-n') ||
        controls[0].getAttribute('aria-disabled') === 'true'
    )
        return false;
    controls[0].click();
    return true;
}
