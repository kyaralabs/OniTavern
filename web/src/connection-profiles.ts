import * as z from 'zod/mini';
import { modelSetting } from '#shared/chat-completion-models.js';
import {
    ADDITIONAL_PARAMETER_FIELDS,
    MINIMAX_ENDPOINT,
    POLLINATIONS_ENDPOINT,
    SILICONFLOW_ENDPOINT,
    ZAI_ENDPOINT,
    custom_prompt_post_processing_types as processing,
} from '#shared/generation-parameters.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import { getCharacter, updateCharacter, editedCards } from './characters.ts';
import type { Connection } from './connection.svelte.ts';
import { fields, string } from './fields.ts';
import { isSource, keyName, presets, providerDraft, providers, savedSource, type Source } from './providers.ts';
import { requestOptions, saveRequestOptions } from './request-options.ts';
import { applyPreset, type PresetChange, type PresetKind } from './writing-presets.ts';

// The stored keys are also the command names used by the current page.
export const labels = {
    api: 'Provider',
    model: 'Model',
    preset: 'Writing preset',
    'api-url': 'Endpoint or region',
    proxy: 'Proxy',
    'secret-id': 'API key or account',
    'openrouter-providers': 'OpenRouter providers',
    'stop-strings': 'Stop strings',
    'start-reply-with': 'Reply prefix',
    'reasoning-template': 'Reasoning template',
    'prompt-post-processing': 'Prompt post-processing',
    'additional-parameters': 'Additional parameters',
    'regex-preset': 'Regex preset',
};
export type Command = keyof typeof labels;
export const commands = Object.keys(labels) as Command[];
const clearable: Command[] = ['stop-strings', 'start-reply-with', 'prompt-post-processing', 'additional-parameters'];
const profile = z.looseObject({ id: z.string(), name: z.string(), exclude: z.nullish(z.array(z.string())) });
const manager = z.looseObject({
    // /profile-get returns the original JSON, including the saved key order.
    profiles: z.array(z.custom<Profile>((value) => profile.safeParse(value).success)),
    selectedProfile: z.nullish(z.string()),
});
export type Profile = z.output<typeof profile>;
export type ProfileChange = PresetChange & { settings: Settings; profile: true; beforeSave?: () => Promise<void> };

export function readProfiles(settings: Settings | undefined) {
    const saved = fields(settings?.extension_settings).connectionManager;
    return manager.safeParse(saved ?? { profiles: [] }).data;
}

export function sourceFor(api: string) {
    const name = api.toLowerCase();
    if (name === 'google') return 'makersuite';
    if (name === 'oai') return 'openai';
    return isSource(name) ? name : undefined;
}

export const endpoints: Partial<Record<Source, [string, string[]?]>> = {
    custom: ['custom_url'],
    vertexai: ['vertexai_region'],
    pollinations: ['pollinations_endpoint', Object.values(POLLINATIONS_ENDPOINT)],
    zai: ['zai_endpoint', Object.values(ZAI_ENDPOINT)],
    siliconflow: ['siliconflow_endpoint', Object.values(SILICONFLOW_ENDPOINT)],
    minimax: ['minimax_endpoint', Object.values(MINIMAX_ENDPOINT)],
};

function regexPresets(settings: Settings) {
    const extensions = fields(settings.extension_settings);
    if (Array.isArray(extensions.disabledExtensions) && extensions.disabledExtensions.includes('regex')) return;
    return Array.isArray(extensions.regex_presets) ? extensions.regex_presets.map(fields) : [];
}

function regexPreset(settings: Settings, id: string) {
    return regexPresets(settings)?.find((item) =>
        [item.id, item.name].some((value) => string(value).localeCompare(id, undefined, { sensitivity: 'base' }) === 0),
    );
}

export function describe(connection: Connection, key: Command, value: string) {
    if (!value) return 'Clears on use';
    if (key === 'api') {
        const source = sourceFor(value);
        return source ? providers[source] : value + ' (unavailable)';
    }
    if (key === 'secret-id') {
        const entry = Object.values(connection.keys ?? {})
            .flat()
            .find((item) => item?.id === value || item?.label === value);
        return entry ? entry.label || 'Saved key' : 'Key unavailable';
    }
    if (key === 'regex-preset') return string(regexPreset(connection.settings ?? {}, value)?.name) || value;
    if (key === 'additional-parameters') return 'Saved overrides';
    if (key === 'prompt-post-processing' && value === 'none') return 'Clears on use';
    return value;
}

export function included(item: Partial<Profile>, key: Command) {
    if (item.exclude?.includes(key)) return;
    const value = item[key];
    return typeof value === 'string' && (value || clearable.includes(key)) ? value : undefined;
}

// Profiles also remember the key for Pollinations when using its anonymous endpoint.
export function profileKey(draft: Connection['baseline']) {
    return keyName(draft) || 'api_key_' + draft.source;
}

export function capture(connection: Connection) {
    const { baseline, keys, settings, source } = connection;
    if (!settings || !source) return {};
    const { custom_prompt_post_processing, ...parameters } = baseline.request;
    const endpoint = endpoints[source]?.[0];
    const regex = regexPresets(settings) ?? [];
    const key = profileKey(baseline);
    return {
        api: source === 'makersuite' ? 'google' : source,
        preset: connection.presetName,
        'api-url': source === 'custom' ? baseline.url : endpoint && string(fields(baseline.options)[endpoint]),
        proxy: baseline.proxy.name || (baseline.proxy.url ? '' : 'None'),
        model: baseline.model,
        'openrouter-providers':
            source === 'openrouter' ? JSON.stringify(baseline.options.openrouter_providers) : undefined,
        'stop-strings': baseline.formatting.custom_stopping_strings,
        'start-reply-with': baseline.formatting.user_prompt_bias,
        'reasoning-template': baseline.formatting.reasoning.name,
        'prompt-post-processing': custom_prompt_post_processing,
        'additional-parameters': Object.values(parameters).some(Boolean) ? JSON.stringify(parameters) : '',
        'secret-id': keys?.[key]?.find((entry) => entry.active)?.id,
        'regex-preset': string((regex.find((item) => item.isSelected) ?? regex[0])?.id),
    };
}

export function editProfile(
    item: Profile,
    name: string,
    exclude: string[],
    current?: Partial<Record<Command, string>>,
) {
    const next: Profile = { ...item, name, exclude };
    if (current) Object.assign(next, current, { mode: 'cc' });
    for (const key of commands) {
        // Only an explicit update can replace a retired profile's source.
        if (!current && key === 'api' && item.api && !sourceFor(string(item.api))) continue;
        if (current ? included(next, key) === undefined : exclude.includes(key) && !item.exclude?.includes(key))
            delete next[key];
    }
    return next;
}

export function withProfiles(settings: Settings, profiles: Profile[], selectedProfile: string | null): ProfileChange {
    const extensions = fields(settings.extension_settings);
    const connectionManager = { ...fields(extensions.connectionManager), profiles, selectedProfile };
    return {
        apiId: 'openai',
        profile: true,
        settings: { ...settings, extension_settings: { ...extensions, connectionManager } },
    };
}

function file(connection: Connection, kind: PresetKind, value: string) {
    const library = connection.library[kind];
    const name = [...library.keys()].find((key) => key.trim().toLowerCase() === value.trim().toLowerCase());
    const preset = name && library.get(name);
    // Older settings can contain the active template's name and markers without its file.
    if (!preset && kind === 'reasoning' && connection.baseline.formatting.reasoning.name === value) return;
    if (!name || !preset)
        throw new Error(
            (kind === 'openai' ? 'Writing preset' : 'Reasoning template') +
                ' not found. Edit the profile to exclude it.',
        );
    return { name, preset };
}

// Preset items contain only IDs. An empty list disables every script, an absent list leaves it alone.
function orderedScripts(scripts: unknown, order: unknown) {
    if (!Array.isArray(scripts) || !scripts.length || !Array.isArray(order)) return;
    const ids = order.map((item) => fields(item).id);
    return scripts
        .map(fields)
        .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
        .map((script) => ({ ...script, disabled: !ids.includes(script.id) }));
}

function applyRegex(change: ProfileChange, connection: Connection, id: string, avatar?: string) {
    const settings = change.settings;
    const options = regexPresets(settings);
    if (!options) return;
    const preset = regexPreset(settings, id);
    if (!preset) throw new Error('Regex preset unavailable. Edit the profile to exclude it.');
    const extensions = fields(settings.extension_settings);
    for (const entry of options) entry.isSelected = entry.id === preset.id;
    const global = orderedScripts(extensions.regex, preset.global);
    if (global) extensions.regex = global;
    const saved = settings.oai_settings ?? settings;
    const name = saved.preset_settings_openai ?? 'Default';
    const original = change.save?.preset ?? connection.library.openai.get(name);
    const scripts = orderedScripts(fields(saved.extensions).regex_scripts, preset.preset);
    if (scripts) {
        saved.extensions = { ...fields(saved.extensions), regex_scripts: scripts };
        if (original) {
            const updated = { ...original, extensions: { ...fields(original.extensions), regex_scripts: scripts } };
            change.save = { name, preset: updated };
        }
    }
    if (avatar && Array.isArray(preset.scoped)) {
        return async () => {
            const card = await getCharacter(avatar);
            const scripts = orderedScripts(card.data.extensions?.regex_scripts, preset.scoped);
            if (!scripts) return;
            await updateCharacter(card, { regex_scripts: scripts });
            editedCards.set(avatar, Date.now());
        };
    }
}

export function applyProfile(connection: Connection, item: Profile, avatar?: string): ProfileChange {
    // Even an excluded provider can identify a retired profile. Never apply its key or URL elsewhere.
    const provider = sourceFor(string(item.api));
    if (item.api && !provider) throw new Error('This provider is no longer available. Create a new profile.');
    const value = (key: Command) => included(item, key);
    if (!connection.settings) throw new Error('Load settings before applying a profile.');
    let next = structuredClone(connection.settings);
    let save: PresetChange['save'];
    const writing = value('preset');
    if (writing && writing !== connection.presetName) {
        const match = file(connection, 'openai', writing);
        // Reselecting the current preset must keep manual edits.
        if (match && match.name !== connection.presetName) {
            const applied = applyPreset(next, 'openai', match.name, match.preset, connection.bindPreset);
            next = applied.settings;
            save = applied.save;
        }
    }
    const template = value('reasoning-template');
    if (template) {
        const match = file(connection, 'reasoning', template);
        if (match) next = applyPreset(next, 'reasoning', match.name, match.preset, false).settings;
    }
    const saved = next.oai_settings ?? next;
    // A bound writing preset can change providers. The explicit profile wins.
    const source = value('api') ? provider : savedSource(next);
    if (!source) throw new Error('Choose a supported provider first.');
    next.main_api = 'openai';
    saved.chat_completion_source = source;
    const [endpoint, choices] = endpoints[source] ?? [];
    const url = value('api-url');
    // If Provider is excluded, an endpoint captured for another API may not apply here.
    if (url && endpoint && (!choices || choices.includes(url))) saved[endpoint] = url;
    const proxy = value('proxy');
    if (proxy) {
        const selected =
            presets(next).find((entry) => entry.name === proxy) ??
            (proxy === 'None' ? { name: proxy, url: '', password: '' } : undefined);
        if (!selected) throw new Error('Proxy not found. Edit the profile to exclude it.');
        next.selected_proxy = selected;
        saved.reverse_proxy = selected.url;
        saved.proxy_password = selected.password ?? '';
    }
    const model = value('model');
    if (model && source !== 'azure_openai') saved[modelSetting(source)] = model;
    const routes = value('openrouter-providers');
    if (source === 'openrouter' && routes) saved.openrouter_providers = z.array(z.string()).parse(JSON.parse(routes));
    const stops = value('stop-strings');
    const prefix = value('start-reply-with');
    if (stops !== undefined || prefix !== undefined) {
        const power = (next.power_user ??= {});
        if (stops !== undefined)
            power.custom_stopping_strings = JSON.stringify(
                z
                    .array(z.unknown())
                    .parse(JSON.parse(stops.trim() || '[]'))
                    .map(String),
            );
        if (prefix !== undefined) power.user_prompt_bias = prefix;
    }

    const request = requestOptions(next, source);
    const mode = value('prompt-post-processing')?.trim().toLowerCase();
    if (mode !== undefined) {
        const selected = mode === 'none' ? '' : mode;
        if (!Object.values(processing).includes(selected)) throw new Error('Unknown prompt post-processing mode.');
        request.custom_prompt_post_processing = selected;
    }
    const parameters = value('additional-parameters');
    if (parameters !== undefined) {
        const parsed = z.looseObject({}).parse(JSON.parse(parameters.trim() || '{}'));
        for (const key of ADDITIONAL_PARAMETER_FIELDS) request[key] = string(parsed[key]);
    }
    saveRequestOptions(next, source, request);

    const extensions = fields(next.extension_settings);
    fields(extensions.connectionManager).selectedProfile = item.id;
    const change: ProfileChange = { apiId: 'openai', profile: true, settings: next, save };
    const regex = value('regex-preset');
    const updateCard = regex && applyRegex(change, connection, regex, avatar);
    const secret = value('secret-id')?.trim();
    const key = profileKey(providerDraft(next));
    const keys = connection.keys?.[key];
    const entry = keys?.find((entry) => entry.id === secret) ?? keys?.find((entry) => entry.label === secret);
    if (secret && !entry) throw new Error('This key is unavailable for the provider. Edit the profile to exclude it.');
    if (updateCard || secret) {
        change.beforeSave = async () => {
            if (updateCard) await updateCard();
            if (secret && entry) {
                const body = { key, id: entry.id };
                await connection.changeKey(key, () => api('POST /api/secrets/rotate', { body }));
                if (!connection.keys?.[key]?.some((item) => item.id === entry.id && item.active))
                    throw new Error('Could not confirm the active key.');
            }
        };
    }
    return change;
}
