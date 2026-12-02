/**
 * Component tests for ChallengeNav.tsx — the "jump to challenge" index above the
 * challenge list that names every active challenge and lets the user click a
 * name to scroll to its card. Covers:
 *   - renders nothing when there are no challenges
 *   - lists every challenge by title, in the order given
 *   - clicking an entry scrolls the matching challenge-<id> element into view
 *   - challenges with a per-challenge override are marked, others are not
 *   - the marker refreshes when a settings-changed event fires
 *   - a team-match challenge carries the T badge with sr-only text, others do not
 */

import { render, screen, fireEvent, waitFor, act } from './helpers/test-utils';
import { fireSettingsChanged } from './helpers/setup';
import { titleRuleInfo } from './helpers/titleRules';
import { ChallengeNav } from '@/components/app/ChallengeNav';
import type { Challenge } from '../../src/ts/core/types/gurushots';
import { invalid } from '../helpers/invalid';
import { createTranslator } from '../../src/ts/core/translations/translator';
import { rendererTranslator } from '../../src/ts/core/translations/renderer';

const challenge = (id: number, title: string) => invalid<Challenge>({ id, title });
/** A running challenge at 5% exposure, which the jump list flags with a red dot. */
const lowExposureChallenge = (id: number, title: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    return invalid<Challenge>({
        id,
        title,
        start_time: nowSec - 3600,
        close_time: nowSec + 3600,
        member: { ranking: { exposure: { exposure_factor: 5 } } },
    });
};

describe('ChallengeNav', () => {
    const defaultTranslate = jest.mocked(rendererTranslator.t).getMockImplementation()!;

    beforeEach(() => {
        jest.mocked(window.api.getChallengeOverrides).mockReset();
        jest.mocked(window.api.getChallengeOverrides).mockResolvedValue({});
        jest.mocked(window.api.getTitleProfile).mockReset();
        jest.mocked(window.api.getTitleProfile).mockResolvedValue(null);
    });

    afterEach(() => {
        jest.restoreAllMocks();
        jest.mocked(rendererTranslator.t).mockImplementation(defaultTranslate);
    });

    test('renders nothing when there are no challenges', () => {
        render(<ChallengeNav challenges={[]} />);
        expect(screen.queryByRole('button')).toBeNull();
    });

    test('renders nothing when challenges is undefined', () => {
        render(<ChallengeNav challenges={undefined} />);
        expect(screen.queryByRole('button')).toBeNull();
    });

    test('a minimal-card challenge keeps its chip but shows no status dots', () => {
        const nowSec = Math.floor(Date.now() / 1000);
        // Marked, yet carrying an open boost window and a low readable exposure:
        // neither may be claimed from fields the app cannot use safely.
        const marked = invalid<Challenge>({
            id: 21,
            title: 'Marked',
            max_photo_submits: 4,
            dataIssues: ['member.boost.timeout'],
            start_time: nowSec - 3600,
            close_time: nowSec + 3600,
            member: { boost: { state: 'AVAILABLE_KEY' }, ranking: { exposure: { exposure_factor: 5 } } },
        });
        render(<ChallengeNav challenges={[marked, challenge(22, 'Plain')]} />);

        const [markedChip, plainChip] = screen.getAllByRole('button', { name: /Marked|Plain/ });
        expect(markedChip.textContent).toMatch(/Marked/);
        expect(markedChip.querySelector('.badge')?.textContent).toBe('4');
        expect(markedChip.querySelector('[data-testid^="pulse-dot"]')).toBeNull();
        expect(plainChip.querySelector('[data-testid^="pulse-dot"]')).toBeNull();
    });

    test('lists every challenge by title in order', () => {
        render(<ChallengeNav challenges={[challenge(1, 'Alpha'), challenge(2, 'Bravo'), challenge(3, 'Charlie')]} />);

        const buttons = screen.getAllByRole('button', { name: /Alpha|Bravo|Charlie/ });
        expect(buttons).toHaveLength(3);
        expect(buttons[0].textContent).toMatch(/Alpha/);
        expect(buttons[1].textContent).toMatch(/Bravo/);
        expect(buttons[2].textContent).toMatch(/Charlie/);
    });

    test('the narrow-screen disclosure opens and closes the same shortcut list', () => {
        render(<ChallengeNav challenges={[challenge(1, 'Alpha')]} />);

        const toggle = screen.getByRole('button', { name: 'app.jumpToChallenge (1)' });
        const list = document.getElementById(toggle.getAttribute('aria-controls')!)!;
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(list.classList.contains('max-sm:hidden')).toBe(true);

        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('true');
        expect(list.classList.contains('max-sm:hidden')).toBe(false);
        expect(list.contains(screen.getByRole('button', { name: 'Alpha' }))).toBe(true);

        fireEvent.click(toggle);
        expect(toggle.getAttribute('aria-expanded')).toBe('false');
        expect(list.classList.contains('max-sm:hidden')).toBe(true);
    });

    test('clicking an entry scrolls the matching card into view', () => {
        render(<ChallengeNav challenges={[invalid<Challenge>({ id: 42, title: 'JumpTo', max_photo_submits: 4 })]} />);

        const fakeCard = Object.assign(document.createElement('div'), { scrollIntoView: jest.fn(), focus: jest.fn() });
        const getById = jest.spyOn(document, 'getElementById').mockReturnValue(fakeCard);

        const chip = screen.getByRole('button', { name: /JumpTo/ });
        expect(chip.querySelector('.badge')?.textContent).toBe('4');
        fireEvent.click(chip);

        expect(getById).toHaveBeenCalledWith('challenge-42');
        expect(fakeCard.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
        expect(fakeCard.focus).toHaveBeenCalledWith({ preventScroll: true });
    });

    test.each([
        [{ type: 'exhibition', badge: 'magazine', max_photo_submits: 4 }, 'M', 'app.challengeFormatMagazine'],
        [{ type: ' MaGaZiNe ' }, 'M', 'app.challengeFormatMagazine'],
        [{ badge: ' ExHiBiTiOn ' }, 'E', 'app.challengeFormatExhibition'],
        [{ type: 'exhibition' }, 'E', 'app.challengeFormatExhibition'],
        [{ type: 'flash', badge: 'fourphoto', max_photo_submits: 4 }, 'F', 'app.challengeFormatFlash'],
        [{ type: 5, badge: 'magazine' }, 'M', 'app.challengeFormatMagazine'],
        [{ type: 5, badge: {}, max_photo_submits: 4 }, '4', 'app.challengePhotoLimit'],
        [{ max_photo_submits: 1 }, '1', 'app.challengePhotoLimit'],
        [{ max_photo_submits: 4 }, '4', 'app.challengePhotoLimit'],
    ])('shows the format for %p', (fields, badge, label) => {
        render(<ChallengeNav challenges={[invalid<Challenge>({ id: 1, title: 'Format', ...fields })]} />);
        const chip = screen.getByRole('button', { name: new RegExp(`Format.*${label}`) });
        const marker = chip.querySelector('.badge')!;
        expect(marker.textContent).toBe(badge);
        expect(marker.getAttribute('aria-hidden')).toBe('true');
        expect(marker.className).toContain('shrink-0');
        expect(chip.querySelector('.truncate')!.getAttribute('title')).toContain(label);
        expect(chip.textContent?.split(label)).toHaveLength(2);
    });

    test.each([
        ['en', 'Exhibition', 'Magazine', 'Photo limit: 4'],
        ['lv', 'Izstāde', 'Žurnāls', 'Maksimālais foto skaits: 4'],
    ])('renders translated format labels in %s', (language, exhibition, magazine, limit) => {
        const translator = createTranslator();
        jest.mocked(rendererTranslator.t).mockImplementation((key, vars) => translator.t(key, vars, language));
        render(
            <ChallengeNav
                challenges={[
                    invalid<Challenge>({ id: 1, title: 'First', type: 'exhibition' }),
                    invalid<Challenge>({ id: 2, title: 'Second', badge: 'magazine' }),
                    invalid<Challenge>({ id: 3, title: 'Third', max_photo_submits: 4 }),
                    invalid<Challenge>({ id: 4, title: 'Fourth', type: 'flash' }),
                ]}
            />,
        );
        for (const [title, label] of [
            ['First', exhibition],
            ['Second', magazine],
            ['Third', limit],
            ['Fourth', 'Flash'],
        ]) {
            const chip = screen.getByRole('button', { name: `${title} (${label})` });
            expect(chip.querySelector('.truncate')!.getAttribute('title')).toBe(`${title} — ${label}`);
        }
    });

    test.each([{}, { max_photo_submits: 0 }, { max_photo_submits: 1.5 }, { max_photo_submits: '4' }])(
        'omits the format for %p',
        (fields) => {
            render(<ChallengeNav challenges={[invalid<Challenge>({ id: 1, title: 'Unknown', ...fields })]} />);
            expect(screen.getByRole('button', { name: 'Unknown' }).querySelector('.badge')).toBeNull();
        },
    );

    test('marks only the challenges that carry a per-challenge override', async () => {
        jest.mocked(window.api.getChallengeOverrides).mockImplementation(async (id) =>
            id === '2' ? { exposureTarget: 90 } : {},
        );

        render(<ChallengeNav challenges={[challenge(1, 'Plain'), challenge(2, 'Tuned')]} />);

        const tuned = screen.getByRole('button', { name: /Tuned/ });
        const plain = screen.getByRole('button', { name: /Plain/ });

        await waitFor(() => expect(tuned.textContent).toMatch(/⚙️/));
        expect(tuned.className).toContain('btn-accent');
        expect(tuned.querySelector('.truncate')!.getAttribute('title')).toMatch(/^Tuned — ./);

        expect(plain.textContent).not.toMatch(/⚙️/);
        expect(plain.className).toBe('btn btn-sm max-w-full whitespace-nowrap');
        expect(plain.querySelector('.truncate')!.getAttribute('title')).toBe('Plain');
    });

    test('marks an automatically profiled challenge without a manual override', async () => {
        jest.mocked(window.api.getChallengeOverrides).mockImplementation(async (id) =>
            id === '4' ? { exposureTarget: 90 } : {},
        );
        jest.mocked(window.api.getTitleProfile).mockImplementation(async (_title, id) =>
            id === '2' || id === '4'
                ? titleRuleInfo({ profile: { name: '4 pics', values: { exposureTarget: 90 } } })
                : id === '3'
                  ? titleRuleInfo({ profile: { name: '4 pics', values: {} }, suppressed: true })
                  : null,
        );

        render(
            <ChallengeNav
                challenges={[
                    challenge(1, 'Plain'),
                    challenge(2, 'Profiled'),
                    challenge(3, 'Suppressed'),
                    challenge(4, 'Mixed'),
                ]}
            />,
        );

        const profiled = screen.getByRole('button', { name: /Profiled/ });
        const suppressed = screen.getByRole('button', { name: /Suppressed/ });
        const mixed = screen.getByRole('button', { name: /Mixed/ });
        await waitFor(() => expect(profiled.textContent).toMatch(/🔄/));
        expect(profiled.querySelector('.truncate')!.getAttribute('title')).toContain('app.titleRuleProfile');
        expect(suppressed.textContent).not.toMatch(/🔄/);
        expect(profiled.className).toContain('btn-info');
        expect(suppressed.className).not.toMatch(/btn-(info|accent|secondary)/);
        expect(mixed.textContent).toMatch(/⚙️.*🔄/);
        expect(mixed.className).toContain('btn-info');
        expect(mixed.className).not.toContain('btn-accent');
        expect(mixed.querySelector('.truncate')!.getAttribute('title')).toContain(
            'app.customSettingsHint · app.titleRuleProfile',
        );
    });

    test('marks a challenge a rule customizes on its own with its own marker and text, not the profile one', async () => {
        jest.mocked(window.api.getTitleProfile).mockImplementation(async (_title, id) =>
            id === '8'
                ? titleRuleInfo({
                      inlineValues: { scenario: 'Plan' },
                      ruleSources: { scenario: { title: 'Seaside', index: 1 } },
                  })
                : // Join-only values change nothing once joined.
                  titleRuleInfo({ inlineValues: { autoJoin: true } }),
        );
        render(<ChallengeNav challenges={[challenge(8, 'Ruled'), challenge(9, 'Join only')]} />);

        const ruled = screen.getByRole('button', { name: /Ruled/ });
        const joinOnly = screen.getByRole('button', { name: /Join only/ });
        await waitFor(() => expect(ruled.textContent).toMatch(/📏/));
        expect(ruled.querySelector('.truncate')!.getAttribute('title')).toContain('app.ruleSettingsHint');
        expect(ruled.textContent).toContain('app.ruleSettingsHint');
        expect(ruled.textContent).not.toContain('app.titleRuleProfile');
        expect(joinOnly.textContent).not.toMatch(/📏/);
        expect(ruled.className).toContain('btn-secondary');
        expect(joinOnly.className).not.toMatch(/btn-(info|accent|secondary)/);
    });

    test('marks a team-match challenge with the T badge and sr-only text, and others not', () => {
        const team = (id: number, title: string) =>
            invalid<Challenge>({
                id,
                title,
                max_photo_submits: 4,
                teamMatch: { us: { name: 'Us', votes: 3 }, them: { name: 'Them', votes: 1 } },
            });
        render(<ChallengeNav challenges={[team(11, 'Team'), challenge(12, 'Solo')]} />);

        const teamChip = screen.getByRole('button', { name: /Team/ });
        const soloChip = screen.getByRole('button', { name: /Solo/ });

        const badge = teamChip.querySelector('.badge');
        expect(badge).not.toBeNull();
        expect(badge!.getAttribute('aria-hidden')).toBe('true');
        expect(badge!.textContent).toBe('T');
        expect(badge!.className).toContain('badge-primary');
        expect(Array.from(teamChip.querySelectorAll('.badge'), (item) => item.textContent)).toEqual(['T', '4']);
        // The label reaches screen readers once, through the hint's sr-only span.
        expect(teamChip.textContent?.match(/app\.teamChallenge/g)).toHaveLength(1);
        expect(teamChip.querySelector('.truncate')!.getAttribute('title')).toContain('app.teamChallenge');

        expect(soloChip.querySelector('.badge')).toBeNull();
        expect(soloChip.textContent).not.toContain('app.teamChallenge');
    });

    test('rings the low-exposure dot on a coloured chip, not on a plain one', async () => {
        jest.mocked(window.api.getChallengeOverrides).mockImplementation(async (id) =>
            id === '1' ? { exposureTarget: 90 } : {},
        );
        jest.mocked(window.api.getTitleProfile).mockImplementation(async (_title, id) =>
            id === '2'
                ? titleRuleInfo({ inlineValues: { scenario: 'Plan' } })
                : id === '4'
                  ? titleRuleInfo({ profile: { name: '4 pics', values: { exposureTarget: 90 } } })
                  : null,
        );

        render(
            <ChallengeNav
                challenges={[
                    lowExposureChallenge(1, 'Manual low'),
                    lowExposureChallenge(2, 'Rule low'),
                    lowExposureChallenge(3, 'Plain low'),
                    lowExposureChallenge(4, 'Profiled low'),
                ]}
            />,
        );

        const manual = screen.getByRole('button', { name: /Manual low/ });
        const rule = screen.getByRole('button', { name: /Rule low/ });
        const plain = screen.getByRole('button', { name: /Plain low/ });
        const profiled = screen.getByRole('button', { name: /Profiled low/ });
        await waitFor(() => expect(manual.className).toContain('btn-accent'));
        await waitFor(() => expect(rule.className).toContain('btn-secondary'));
        await waitFor(() => expect(profiled.className).toContain('btn-info'));
        const dotParent = (chip: HTMLElement) =>
            chip.querySelector<HTMLElement>('[data-testid="pulse-dot-error"]')!.parentElement!;
        for (const chip of [manual, rule, profiled]) {
            expect(dotParent(chip).className).toContain('ring-base-100');
            expect(dotParent(chip).className).toContain('rounded-selector');
        }
        // No wrapper on a plain chip: the dot sits directly in the chip button.
        expect(dotParent(plain)).toBe(plain);
    });

    test("draws the boost dot in the chip's own content colour on a profiled chip, and plain on others", async () => {
        jest.mocked(window.api.getTitleProfile).mockImplementation(async (_title, id) =>
            id === '1' ? titleRuleInfo({ profile: { name: '4 pics', values: { exposureTarget: 90 } } }) : null,
        );
        const nowSec = Math.floor(Date.now() / 1000);
        const boosted = (id: number, title: string) =>
            invalid<Challenge>({
                id,
                title,
                start_time: nowSec - 3600,
                close_time: nowSec + 3600,
                member: { boost: { state: 'AVAILABLE_KEY' }, ranking: { exposure: { exposure_factor: 50 } } },
            });

        render(<ChallengeNav challenges={[boosted(1, 'Profiled boost'), boosted(2, 'Plain boost')]} />);

        const profiled = screen.getByRole('button', { name: /Profiled boost/ });
        const plain = screen.getByRole('button', { name: /Plain boost/ });
        await waitFor(() => expect(profiled.className).toContain('btn-info'));
        expect(profiled.querySelector('.bg-info-content')).not.toBeNull();
        expect(profiled.querySelector('.status-info')).toBeNull();
        expect(plain.querySelector('.status-info')).not.toBeNull();
        expect(plain.querySelector('.bg-info-content')).toBeNull();
        const dotParent = (chip: HTMLElement) =>
            chip.querySelector<HTMLElement>('[data-testid="pulse-dot-info"]')!.parentElement!;
        expect(dotParent(profiled).className).toContain('ring-base-100');
        expect(dotParent(plain)).toBe(plain);
    });

    test('marks nothing when a per-challenge override read fails', async () => {
        // The IPC handler falls back to null on error — a failed read must not
        // light up the chip.
        jest.mocked(window.api.getChallengeOverrides).mockResolvedValue(null);

        render(<ChallengeNav challenges={[challenge(7, 'Solo')]} />);

        await waitFor(() => expect(window.api.getChallengeOverrides).toHaveBeenCalledWith('7'));
        expect(screen.getByRole('button', { name: /Solo/ }).textContent).not.toMatch(/⚙️/);
    });

    test('picks up an override saved after mount, via settings-changed', async () => {
        // The modal saving an override broadcasts settings-changed; the marker
        // has to follow without a remount.
        render(<ChallengeNav challenges={[challenge(5, 'Later')]} />);

        const chip = screen.getByRole('button', { name: /Later/ });
        await waitFor(() => expect(window.api.getChallengeOverrides).toHaveBeenCalledWith('5'));
        expect(chip.textContent).not.toMatch(/⚙️/);

        jest.mocked(window.api.getChallengeOverrides).mockResolvedValue({ exposureTarget: 80 });
        await act(async () => {
            fireSettingsChanged();
        });

        await waitFor(() => expect(chip.textContent).toMatch(/⚙️/));
    });

    test('picks up a newly assigned automatic profile via settings-changed', async () => {
        render(<ChallengeNav challenges={[challenge(6, 'Later Profile')]} />);

        const chip = screen.getByRole('button', { name: /Later Profile/ });
        await waitFor(() => expect(window.api.getTitleProfile).toHaveBeenCalledWith('Later Profile', '6'));
        expect(chip.textContent).not.toMatch(/🔄/);

        jest.mocked(window.api.getTitleProfile).mockResolvedValue(
            titleRuleInfo({ profile: { name: '4 pics', values: {} } }),
        );
        await act(async () => {
            fireSettingsChanged();
        });

        await waitFor(() => expect(chip.textContent).toMatch(/🔄/));
    });

    test('reads each id once when the list repeats one', async () => {
        render(<ChallengeNav challenges={[challenge(3, 'Dup A'), challenge(3, 'Dup B')]} />);

        await waitFor(() => expect(window.api.getChallengeOverrides).toHaveBeenCalledWith('3'));
        expect(window.api.getChallengeOverrides).toHaveBeenCalledTimes(1);
    });
});
