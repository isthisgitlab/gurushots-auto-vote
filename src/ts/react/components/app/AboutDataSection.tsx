import { useState } from 'react';
import { useTranslation } from '@/contexts/TranslationContext';
import { useSettingsNav } from '@/contexts/SettingsNavContext';
import { ToneIcon } from '@/components/ui/ToneNote';
import { openDonatePage } from '@/api/donate';
import { usePlatformCapabilities } from '@/api/usePlatformCapabilities';
import { matchesFilterTexts } from '@/utils/matchesSettingFilter';
import { displayVersion } from '../../../core/appVersion';
import { LicensesModal } from './LicensesModal';
import { DeleteLocalDataModal } from './DeleteLocalDataModal';

import type { SettingFilterTexts } from '@/utils/matchesSettingFilter';
import type { Translate } from '../../../core/translations/translator';

const ABOUT_DATA_NAME_KEYS = [
    'about.title',
    'about.version',
    'about.donateButton',
    'about.licensesButton',
    'about.dangerTitle',
    'about.deleteButton',
];
const ABOUT_DATA_DESCRIPTION_KEYS = ['about.donateDesc', 'about.licensesDesc', 'about.deleteDesc'];

/**
 * The texts of the block the settings filter searches, like the section's cells.
 */
export const aboutDataTexts = (t: Translate): SettingFilterTexts => ({
    names: ABOUT_DATA_NAME_KEYS.map((key) => t(key)),
    descriptions: ABOUT_DATA_DESCRIPTION_KEYS.map((key) => t(key)),
});

/**
 * Whether the block matches the settings filter `query`.
 */
export const aboutDataMatchesFilter = (t: Translate, query: string, namesOnly: boolean): boolean =>
    matchesFilterTexts(aboutDataTexts(t), query, namesOnly);

/**
 * The Application panel's last block: the donation row, the third-party licenses, and the danger zone with
 * "Delete all local data".
 */
export function AboutDataSection({ showAll }: { showAll?: boolean }) {
    const { t } = useTranslation();
    const { query, namesOnly } = useSettingsNav();
    const { showsLocalDataWipe } = usePlatformCapabilities();
    const [licensesOpen, setLicensesOpen] = useState(false);
    const [deleteOpen, setDeleteOpen] = useState(false);
    const shown = showAll || aboutDataMatchesFilter(t, query, namesOnly);
    return (
        <div className={`mb-4 ${shown ? '' : 'hidden'}`}>
            <h5 className="font-medium text-sm opacity-70 mb-2 mt-3">{t('about.title')}</h5>
            <p className="text-sm mb-4">{t('about.version', { version: displayVersion() })}</p>
            <div className="flex flex-wrap items-center gap-3 mb-4">
                <button type="button" className="btn btn-outline btn-sm" onClick={openDonatePage}>
                    {t('about.donateButton')}
                </button>
                <span className="text-xs text-base-content/70">{t('about.donateDesc')}</span>
            </div>
            <div className="flex flex-wrap items-center gap-3 mb-4">
                <button type="button" className="btn btn-outline btn-sm" onClick={() => setLicensesOpen(true)}>
                    {t('about.licensesButton')}
                </button>
                <span className="text-xs text-base-content/70">{t('about.licensesDesc')}</span>
            </div>
            {showsLocalDataWipe && (
                <div className="rounded-lg border border-error/50 p-3">
                    <h6 className="font-medium text-sm mb-1">
                        <ToneIcon tone="error" />
                        {t('about.dangerTitle')}
                    </h6>
                    <div className="flex flex-wrap items-center gap-3">
                        <button type="button" className="btn btn-error btn-sm" onClick={() => setDeleteOpen(true)}>
                            {t('about.deleteButton')}
                        </button>
                        <span className="text-xs text-base-content/70">{t('about.deleteDesc')}</span>
                    </div>
                </div>
            )}
            <LicensesModal isOpen={licensesOpen} onClose={() => setLicensesOpen(false)} />
            <DeleteLocalDataModal isOpen={deleteOpen} onClose={() => setDeleteOpen(false)} />
        </div>
    );
}
