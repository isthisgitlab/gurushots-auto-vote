import { useTranslation } from '@/contexts/TranslationContext';

/**
 * Explains what credentials work in Test mode.
 */
export function ModeInfoText({ isMock }: { isMock: boolean }) {
    const { t } = useTranslation();

    return isMock ? <p className="text-center text-sm mt-4 text-base-content/70">{t('login.mockModeInfo')}</p> : null;
}
