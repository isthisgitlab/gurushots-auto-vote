import { useRendererEnvironment } from '@/contexts/RendererEnvironment';
import { useId, useState } from 'react';
import type { ComponentChildren } from 'preact';
import type { Challenge } from '../../../core/types/gurushots';
import type { PulseDotVariant } from '../ui/PulseDot';
import { scrollToChallenge } from '@/utils/scrollToChallenge';
import { PulseDot } from '../ui/PulseDot';
import { ICON_PATHS, StrokeIcon } from '../ui/StrokeIcon';

/**
 * Bordered panel above the challenge list holding a heading (emoji +
 * label + count) and a wrapping row of chips. Shared by ChallengeNav
 * and BoostWindowBanner.
 */
export function ChipListPanel({
    icon,
    label,
    count,
    collapseOnMobile = false,
    children,
}: {
    icon: string;
    label: string;
    count: number;
    collapseOnMobile?: boolean;
    children: ComponentChildren;
}) {
    const [expanded, setExpanded] = useState(false);
    const listId = useId();
    const heading = (
        <>
            <span aria-hidden="true">{icon}</span> {label} ({count})
        </>
    );
    return (
        <div className="rounded-lg border border-base-300 bg-base-100 p-2 mb-4">
            {collapseOnMobile && (
                <button
                    type="button"
                    className="group btn btn-ghost w-full min-h-10 h-auto justify-between text-left sm:hidden"
                    aria-expanded={expanded}
                    aria-controls={listId}
                    onClick={() => setExpanded(!expanded)}
                >
                    <span>{heading}</span>
                    <StrokeIcon
                        d={ICON_PATHS.chevronUp}
                        className="size-4 shrink-0 rotate-180 group-aria-expanded:rotate-0"
                    />
                </button>
            )}
            <div className={`text-sm font-medium mb-2${collapseOnMobile ? ' hidden sm:block' : ''}`}>{heading}</div>
            <div
                id={collapseOnMobile ? listId : undefined}
                className={`flex flex-wrap gap-2${collapseOnMobile && !expanded ? ' max-sm:hidden' : ''}`}
            >
                {children}
            </div>
        </div>
    );
}

/**
 * One anchor chip: a small button that smooth-scrolls to the matching
 * ChallengeCard (id="challenge-<id>"). Content is caller-supplied so a
 * chip can carry extra detail (e.g. the boost countdown); `className`
 * appends DaisyUI button modifiers so a caller can set a chip apart
 * (e.g. BoostWindowBanner's `btn-info` chips). The chip keeps the stock
 * `btn-sm` height at every size while other buttons carry a mobile-only
 * 40px floor (`max-sm:min-h-10`); a title too long for the row is
 * truncated by ChipTitle rather than wrapping the chip taller.
 */
export function ChallengeChip({
    challengeId,
    className = '',
    children,
}: {
    challengeId: Challenge['id'];
    className?: string;
    children: ComponentChildren;
}) {
    const environment = useRendererEnvironment();
    return (
        <button
            type="button"
            className={`btn btn-sm max-w-full whitespace-nowrap${className ? ` ${className}` : ''}`}
            onClick={() => scrollToChallenge(challengeId, environment)}
        >
            {children}
        </button>
    );
}

/**
 * Challenge title inside a ChallengeChip: shrinks and ellipsizes when the
 * chip hits the row width, with the full title on hover. `hint` is appended
 * to that tooltip — the text covers most of the chip, so a chip-level hint
 * must live here to stay visible.
 */
export function ChipTitle({ hint, children }: { hint?: string; children?: ComponentChildren }) {
    return (
        <span className="truncate" title={[children, hint].filter(Boolean).join(' — ') || undefined}>
            {children}
        </span>
    );
}

const alwaysPulse = () => true;

/**
 * Alert summary above the challenge list: a ChipListPanel with one chip per
 * flagged challenge (status dot + title + caller-supplied detail), each
 * scrolling to its card. Renders nothing when `items` is empty. Shared by
 * BoostWindowBanner and LowExposureBanner; the colour classes are passed whole
 * (never assembled) so Tailwind's scanner sees them.
 *
 * @param props.label - already-translated heading
 * @param props.chipClassName - DaisyUI button colour class for every chip
 * @param props.dotVariant - PulseDot colour variant
 * @param props.pulse - whether an item's dot pings
 * @param props.detail - trailing chip text
 */
export function ChallengeAlertPanel<Item extends { id: Challenge['id']; title: string }>({
    icon,
    label,
    items,
    chipClassName,
    dotVariant,
    pulse = alwaysPulse,
    detail,
}: {
    icon: string;
    label: string;
    items: Item[];
    chipClassName: string;
    dotVariant: PulseDotVariant;
    pulse?: (item: Item) => boolean;
    detail: (item: Item) => ComponentChildren;
}) {
    if (items.length === 0) return null;

    return (
        <ChipListPanel icon={icon} label={label} count={items.length}>
            {items.map((c) => (
                <ChallengeChip key={c.id} challengeId={c.id} className={chipClassName}>
                    <PulseDot variant={dotVariant} pulse={pulse(c)} size="status-sm" onBadge />
                    <ChipTitle>{c.title}</ChipTitle>
                    {detail(c)}
                </ChallengeChip>
            ))}
        </ChipListPanel>
    );
}
