import * as z from 'zod/mini';
import {
    presetFields,
    readChatCompletionPreset,
    sensitiveFields,
    editChatCompletionSettings,
} from '#shared/chat-completion-presets.js';
import { isRetiredChatSource } from '#shared/removed-apis.js';
import { removeLogitBias } from '#shared/removed-sources.js';
import { default_settings } from '#shared/generation-parameters.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fields, string, type Fields } from './fields.ts';
import { presets, resolveProvider } from './providers.ts';
import { replyFormatting } from './reply-formatting.ts';
import { writingSettings } from './solo.ts';

export type PresetKind = 'openai' | 'reasoning';
export type PresetChange = {
    apiId: PresetKind;
    settings?: Settings;
    save?: { name: string; preset: Fields };
    remove?: string;
};

const defaults: Fields = default_settings;
const identified = z.looseObject({ identifier: z.string() });
const writingFile = z.looseObject({
    prompts: z.optional(z.array(identified)),
    prompt_order: z.optional(z.array(z.looseObject({ order: z.array(identified) }))),
    extensions: z.nullish(z.looseObject({})),
});
const templateFile = z.looseObject({
    name: z.string(),
    prefix: z.string(),
    suffix: z.string(),
    separator: z.string(),
});
export const replyPrefix = z.object({ value: z.string(), show: z.boolean() });

export function checkedFile(kind: PresetKind, value: unknown) {
    if (kind === 'reasoning') return templateFile.parse(value);
    const file = writingFile.parse(value);
    removeLogitBias(file);
    // Numeric controls in older presets may be strings. Reject broken values
    // before they can replace the active prompt or produce an invalid request.
    for (const [key, [setting]] of Object.entries(presetFields)) {
        const input = file[key];
        if (input == null || setting === 'workers_ai_account_id') continue;
        const fallback = defaults[setting];
        if (
            (typeof fallback === 'string' && typeof input !== 'string') ||
            (typeof fallback === 'number' &&
                ((typeof input !== 'number' && (typeof input !== 'string' || !input.trim())) ||
                    !Number.isFinite(Number(input))))
        ) {
            throw new Error('Invalid preset field: ' + key);
        }
    }
    return file;
}

export const privateFields = [...sensitiveFields, 'additional_parameters'];

export function withoutConnection(preset: Fields) {
    const copy = { ...preset };
    for (const [key, [, connection]] of Object.entries(presetFields)) {
        if (connection) delete copy[key];
    }
    delete copy.openrouter_group_models;
    delete copy.openrouter_sort_models;
    delete copy.cometapi_model;
    delete copy.additional_parameters;
    return copy;
}

export function currentPreset(kind: PresetKind, name: string, original: Fields | undefined, settings: Settings) {
    if (kind === 'reasoning') {
        const { prefix, suffix, separator } = replyFormatting(settings).reasoning;
        const copy: Fields = {
            ...original,
            ...fields(settings.power_user?.reasoning),
            name,
            prefix,
            suffix,
            separator,
        };
        for (const key of ['auto_parse', 'add_to_prompts', 'auto_expand', 'show_hidden', 'max_additions'])
            delete copy[key];
        return copy;
    }
    const { preset } = readChatCompletionPreset(name, original);
    const values: Fields = writingSettings(settings);
    for (const [key, [setting]] of Object.entries(presetFields)) preset[key] = values[setting];
    return preset;
}

export function changeName(settings: Settings, kind: PresetKind, name: string, previous?: string) {
    const next = structuredClone(settings);
    if (kind === 'reasoning') {
        if (previous && replyFormatting(settings).reasoning.name !== previous) return next;
        next.power_user = { ...next.power_user, reasoning: { ...fields(next.power_user?.reasoning), name } };
    } else {
        const saved = next.oai_settings ?? next;
        if (!previous || (saved.preset_settings_openai ?? 'Default') === previous) saved.preset_settings_openai = name;
        const allowed = fields(fields(next.extension_settings).preset_allowed_regex);
        const account = fields(next.accountStorage);
        const oldKey = 'AlertRegex_openai_' + previous;
        if (previous && account[oldKey]) {
            if (name) account['AlertRegex_openai_' + name] = account[oldKey];
            delete account[oldKey];
        }
        if (previous && Array.isArray(allowed.openai) && allowed.openai.includes(previous)) {
            allowed.openai = allowed.openai.flatMap((item) => (item === previous ? (name ? [name] : []) : [item]));
        }
    }
    return next;
}

export function applyPreset(
    settings: Settings,
    kind: PresetKind,
    name: string,
    value: Fields,
    bind: boolean,
): PresetChange {
    const next = changeName(settings, kind, name);
    const change: PresetChange = { apiId: kind, settings: next };
    if (kind === 'reasoning') {
        const { prefix, suffix, separator } = templateFile.parse(value);
        Object.assign(fields(next.power_user?.reasoning), { prefix, suffix, separator });
        return change;
    }

    const { preset, migrated } = readChatCompletionPreset(name, checkedFile(kind, value));
    if (migrated) change.save = { name, preset };
    const saved = next.oai_settings ?? next;
    const bound = bind && !isRetiredChatSource(preset.chat_completion_source);
    saved.bind_preset_to_connection = bind;
    const edits: Fields = {};
    if (preset.prompts) {
        delete saved.main_prompt;
        delete saved.nsfw_prompt;
        delete saved.jailbreak_prompt;
    }
    for (const [key, [setting, connection]] of Object.entries(presetFields)) {
        if (key === 'azure_openai_model' || (connection && !bound)) continue;
        const input = preset[key];
        if (input === undefined) continue;
        edits[setting] = typeof input === 'string' && typeof defaults[setting] === 'number' ? Number(input) : input;
    }
    editChatCompletionSettings(saved, edits);
    saved.extensions = preset.extensions || {};
    const previous = settings.oai_settings ?? settings;
    if (
        saved.azure_base_url !== previous.azure_base_url ||
        saved.azure_deployment_name !== previous.azure_deployment_name
    )
        saved.azure_openai_model = '';
    if (bound && ('reverse_proxy' in preset || 'proxy_password' in preset)) {
        const old = resolveProvider(settings);
        const url = string(preset.reverse_proxy ?? old.reverse_proxy);
        const password = url
            ? string(preset.proxy_password ?? (url === old.reverse_proxy ? old.proxy_password : ''))
            : '';
        const list = presets(next);
        const existing = list.find((item) => item.url === url && (item.password ?? '') === password);
        let label = url || 'None';
        while (list.some((item) => item.name === label)) label += ' (preset)';
        next.selected_proxy = existing ?? { name: label, url, password };
        if (!existing) next.proxies = [...(Array.isArray(next.proxies) ? next.proxies : []), next.selected_proxy];
        saved.reverse_proxy = url;
        saved.proxy_password = password;
    }
    return change;
}
