import { useEffect } from 'react';
import { useRendererEnvironment } from '@/contexts/RendererEnvironment';

// The theme the host's effective projection last asked this window to paint, for a Cancel to put back.
const effectiveThemes = new WeakMap<HTMLElement, string>();

/**
 * Mirror a DaisyUI theme name onto `<html data-theme>`. A falsy theme (e.g. settings not loaded yet) leaves the current
 * attribute alone. `applied` counts every effective projection taken (useEffectiveSettings): the theme is painted again on each,
 * so a theme previewed in the settings form never outlives the projection that is current.
 */
export function useDocumentTheme(theme: string | null | undefined, applied: number) {
    const surface = useRendererEnvironment()?.surface ?? document.documentElement;
    useEffect(() => {
        if (!theme) return undefined;
        effectiveThemes.set(surface, theme);
        surface.setAttribute('data-theme', theme);
        // A window that no longer paints it has no theme to put back.
        return () => {
            if (effectiveThemes.get(surface) === theme) effectiveThemes.delete(surface);
        };
    }, [theme, applied, surface]);
}

/** The theme this window paints for the installation now (null before one was): what a cancelled preview goes back to. */
export const currentEffectiveTheme = (surface: HTMLElement): string | null => effectiveThemes.get(surface) ?? null;
