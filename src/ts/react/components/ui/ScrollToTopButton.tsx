import { useRendererEnvironment } from '@/contexts/RendererEnvironment';
import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from '@/contexts/TranslationContext';
import { scrollBehavior } from '@/utils/scrollBehavior';
import { StrokeIcon, ICON_PATHS } from './StrokeIcon';

// Main page is window-scrolled; show the button once past this many pixels.
const SCROLL_THRESHOLD = 300;

/**
 * Floating button that scrolls the window back to the top (smoothly, unless the user prefers reduced motion).
 * Hidden until the page is scrolled past the threshold.
 */
export function ScrollToTopButton() {
    const { t } = useTranslation();
    const scroll = useRendererEnvironment()?.scroll;
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        const onScroll = () => setVisible((scroll?.scrollTop ?? window.scrollY) > SCROLL_THRESHOLD);
        onScroll();
        const target = scroll ?? window;
        target.addEventListener('scroll', onScroll, { passive: true });
        return () => target.removeEventListener('scroll', onScroll);
    }, [scroll]);

    const handleClick = useCallback(() => {
        (scroll ?? window).scrollTo({ top: 0, behavior: scrollBehavior() });
    }, [scroll]);

    if (!visible) {
        return null;
    }

    return (
        <button
            className="btn btn-sm btn-square btn-neutral shadow-lg fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 max-sm:min-h-10 max-sm:min-w-10"
            onClick={handleClick}
            title={t('app.scrollToTop')}
            aria-label={t('app.scrollToTop')}
        >
            <StrokeIcon className="w-4 h-4" d={ICON_PATHS.chevronUp} />
        </button>
    );
}
