import type { Settings } from '../../shared/contracts/settings.ts';
import { fields } from './fields.ts';

// Older installations kept these preferences in this browser, before accounts had their own settings.
const MIGRATABLE_KEYS = [
    /^AlertRegex_/,
    /^AlertWI_/,
    /^Characters_PerPage$/,
    /^DataBank_sortField$/,
    /^DataBank_sortOrder$/,
    /^extensions_sortByName$/,
    /^FeatherlessModels_PerPage$/,
    /^GroupMembers_PerPage$/,
    /^GroupCandidates_PerPage$/,
    /^LNavLockOn$/,
    /^LNavOpened$/,
    /^mediaWarningShown:/,
    /^NavLockOn$/,
    /^NavOpened$/,
    /^Personas_PerPage$/,
    /^Personas_GridView$/,
    /^Proxy_SkipConfirm_/,
    /^qr--executeShortcut$/,
    /^qr--syntax$/,
    /^qr--tabSize$/,
    /^qr--wrap$/,
    /^RegenerateWithCtrlEnter$/,
    /^SelectedNavTab$/,
    /^sendAsNamelessWarningShown$/,
    /^StoryStringValidationCache$/,
    /^WINavOpened$/,
    /^WI_PerPage$/,
    /^world_info_sort_order$/,
];

export function migrateAccountStorage(settings: Settings, storage: Storage) {
    const saved = fields(settings.accountStorage);
    if (Object.hasOwn(saved, '__migrated')) return;
    const entries = Object.keys(storage).filter((key) => MIGRATABLE_KEYS.some((pattern) => pattern.test(key)));
    if (!entries.length) return;
    const legacy = Object.fromEntries(entries.map((key) => [key, storage.getItem(key)]));
    settings.accountStorage = { ...legacy, ...saved, __migrated: '1' };

    // A failed save must leave the preferences available on reload.
    return () => {
        for (const key of entries) {
            if (storage.getItem(key) === legacy[key]) storage.removeItem(key);
        }
    };
}
