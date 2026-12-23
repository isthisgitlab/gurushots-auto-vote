import { createContext, useContext, useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { rendererTranslator } from '../../core/translations/renderer';
import { DEFAULT_LANGUAGE, isSupportedLanguage, resolveLanguage } from '../../core/translations/translator';
import { useIpcQuery } from '../api/useIpcQuery';
import { useEffectivePresentation } from '../api/useEffectiveSettings';
import * as ipc from '../api/ipc';

import type { ComponentChildren } from 'preact';
import type { IpcQueryTools } from '../api/useIpcQuery';
import type { TranslateVars } from '../../core/translations/translator';
import { useRendererEnvironment } from './RendererEnvironment';
import { errorMessage } from '../../core/errorMessage';

/**
 * What useTranslation returns.
 */
export interface TranslationContextValue {
    /** the key's text in the current language, with the placeholders filled */
    t: (key: string, vars?: TranslateVars) => string;
    language: string;
    /** resolves whether the language was saved */
    setLanguage: (lang: string) => Promise<boolean>;
    getCurrentLanguage: () => string;
    ready: boolean;
}

const TranslationContext = createContext<TranslationContextValue | null>(null);

const fetchLanguage = () => ipc.getSetting('language');

// Hand a language to the page translator and mark the document with it (screen readers pick their voice and
// hyphenation from `lang`), so hook-less consumers (ErrorBoundary, Modal) render in the same language.
const adoptLanguage = (language: string, surface: HTMLElement) => {
    rendererTranslator.setCurrentLanguage(language);
    surface.lang = language;
};

// Adopt a language before publishing it.
const applyLanguage = (
    saved: unknown,
    { setData }: Pick<IpcQueryTools<string, Error>, 'setData'>,
    surface: HTMLElement,
) => {
    const language = resolveLanguage(saved);
    adoptLanguage(language, surface);
    setData(language);
};

/** Fire-and-forget: a language that failed to save is logged, never thrown. */
const logLanguageSaveFailure = (reason: unknown) => {
    void ipc.logRendererError(`Could not save language to settings: ${reason}`);
};

/**
 * The renderer's translation adapter: reads the saved language through the
 * ipc module, persists changes the same way, follows a language saved
 * elsewhere (another window, the CLI) through settings-changed, and exposes
 * `t` bound to the current language. `ready` turns true once the saved
 * language has been read (or the read failed, leaving English) and the effective
 * one has been asked for.
 *
 * What the window paints is the effective language: the saved one, or a running scenario's published
 * one over it (useEffectiveSettings.ts). Once an effective language is known it wins over the saved one,
 * and a withdrawal is simply the next projection carrying the saved language again; nothing is written to
 * the settings for either. The native menu follows through the same refresh route a saved change uses.
 */
export function TranslationProvider({ children }: { children?: ComponentChildren }) {
    const surface = useRendererEnvironment()?.surface ?? document.documentElement;
    // The effective language once one is known: the saved language no longer decides what is painted.
    const effectiveRef = useRef<string | null>(null);
    const applyBaseline = useCallback(
        (saved: unknown, tools: Pick<IpcQueryTools<string, Error>, 'setData'>) => {
            if (effectiveRef.current === null) applyLanguage(saved, tools, surface);
        },
        [surface],
    );
    const {
        data: language,
        setData,
        loading,
    } = useIpcQuery(fetchLanguage, { initialData: DEFAULT_LANGUAGE, apply: applyBaseline });
    const { presentation, settled, refresh } = useEffectivePresentation();
    const effectiveLanguage = presentation?.language ?? null;

    // Every successful settings write broadcasts settings-changed, so a
    // language saved in another window (or edited through the CLI) lands here
    // without a reload, straight from the payload: no refetch, so `ready`
    // never flips back. A payload without `app.language`
    // did not change it. This window's own setLanguage is echoed back too;
    // applying the same language again is a no-op.
    useLayoutEffect(
        () =>
            ipc.onSettingsChanged((changed: { app?: { language?: unknown } } | null | undefined) => {
                if (changed?.app?.language === undefined) return;
                applyBaseline(changed.app.language, { setData });
            }),
        [setData, applyBaseline],
    );

    // The effective language, as the host last published it: painted when it differs from what the window shows.
    useLayoutEffect(() => {
        if (effectiveLanguage === null) return;
        effectiveRef.current = effectiveLanguage;
        const next = resolveLanguage(effectiveLanguage);
        if (next === language) return;
        adoptLanguage(next, surface);
        setData(next);
        Promise.resolve(ipc.refreshMenu()).catch(() => {});
    }, [effectiveLanguage, language, setData, surface]);

    // A new `t` per language re-renders memoized consumers, so the text
    // always matches `language`.
    const t = useCallback(
        (key: string, vars?: TranslateVars): string => rendererTranslator.t(key, vars, language),
        [language],
    );

    // Persist first; the UI switches only once the language is saved. The
    // set-setting handler reports a rejected write as `false` rather than
    // throwing, so both outcomes count as a failed save. Resolves whether the
    // language was saved. A saved change also reloads the main process's
    // translator and native menu (refresh-menu; a no-op stub on Capacitor),
    // best-effort, from this one place.
    const setLanguage = useCallback(
        async (lang: string) => {
            if (!isSupportedLanguage(lang)) return false;
            let saved;
            try {
                saved = await ipc.setSetting('language', lang);
            } catch (error) {
                logLanguageSaveFailure(errorMessage(error) ?? error);
                return false;
            }
            if (saved === false) {
                logLanguageSaveFailure('the settings store rejected the write');
                return false;
            }
            // The saved language is what this window paints unless a scenario's effective one is over it: the host says which.
            if (effectiveRef.current === null) {
                adoptLanguage(lang, surface);
                setData(lang);
            }
            Promise.resolve(ipc.refreshMenu()).catch(() => {});
            await refresh();
            return true;
        },
        [setData, refresh, surface],
    );

    const getCurrentLanguage = useCallback(() => language, [language]);

    const value = useMemo(
        () => ({ t, language, setLanguage, getCurrentLanguage, ready: !loading && settled }),
        [t, language, setLanguage, getCurrentLanguage, loading, settled],
    );

    return <TranslationContext.Provider value={value}>{children}</TranslationContext.Provider>;
}

/**
 * Hook to access translation context
 */
export function useTranslation(): TranslationContextValue {
    const context = useContext(TranslationContext);
    if (!context) {
        throw new Error('useTranslation must be used within a TranslationProvider');
    }
    return context;
}
