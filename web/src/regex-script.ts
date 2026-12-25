import * as z from 'zod/mini';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fields } from './fields.ts';

// Older and imported scripts can predate any of the optional controls.
export const scriptSchema = z.looseObject({
    id: z._default(z.string(), ''),
    scriptName: z.string(),
    findRegex: z._default(z.string(), ''),
    replaceString: z._default(z.string(), ''),
    trimStrings: z._default(z.array(z.string()), []),
    placement: z._default(z.array(z.number()), []),
    disabled: z._default(z.boolean(), false),
    markdownOnly: z._default(z.boolean(), false),
    promptOnly: z._default(z.boolean(), false),
    runOnEdit: z._default(z.boolean(), false),
    substituteRegex: z._default(z.number(), 0),
    minDepth: z._default(z.nullable(z.number()), null),
    maxDepth: z._default(z.nullable(z.number()), null),
});
export const scripts = z.array(scriptSchema);

export function regexEnabled(settings: Settings) {
    const disabled = fields(settings.extension_settings).disabledExtensions;
    return !Array.isArray(disabled) || !disabled.includes('regex');
}

// A newly imported character can reuse a deleted card's filename.
export function forgetCardScripts(settings: Settings, avatar: string): Settings {
    const key = 'AlertRegex_' + avatar;
    const extensions = fields(settings.extension_settings);
    const allowed = extensions.character_allowed_regex;
    let next = settings;
    if (Array.isArray(allowed) && allowed.includes(avatar)) {
        next = {
            ...next,
            extension_settings: { ...extensions, character_allowed_regex: allowed.filter((name) => name !== avatar) },
        };
    }
    if (Object.hasOwn(fields(settings.accountStorage), key)) {
        const accountStorage = { ...fields(settings.accountStorage) };
        delete accountStorage[key];
        next = { ...next, accountStorage };
    }
    return next;
}

export type EmbeddedScope = 'scoped' | 'preset';
export type Scope = 'global' | EmbeddedScope;

export function permission(settings: Settings, scope: EmbeddedScope, key: string) {
    const extensions = fields(settings.extension_settings);
    const preset = scope === 'preset';
    const list = preset ? fields(extensions.preset_allowed_regex).openai : extensions.character_allowed_regex;
    const alert = 'AlertRegex_' + (preset ? 'openai_' : '') + key;
    const allowed = Array.isArray(list) && list.includes(key);
    return {
        allowed,
        ask: !allowed && !fields(settings.accountStorage)[alert],
        change(allow: boolean) {
            const names = Array.isArray(list) ? list.filter((value) => value !== key) : [];
            if (allow) names.push(key);
            const update = preset
                ? { preset_allowed_regex: { ...fields(extensions.preset_allowed_regex), openai: names } }
                : { character_allowed_regex: names };
            return {
                ...settings,
                extension_settings: { ...extensions, ...update },
                accountStorage: { ...fields(settings.accountStorage), [alert]: 'true' },
            };
        },
    };
}
