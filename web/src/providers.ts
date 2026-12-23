import { modelSelection, modelSetting, type ModelIds, type ProviderModel } from '#shared/chat-completion-models.js';
import { default_settings as defaults, proxySupportedSources } from '#shared/generation-parameters.js';
import { getStringHash } from '#shared/strings.js';
import { proxyPreset, type Settings, type ProxyPreset } from '../../shared/contracts/settings.ts';
import { fields, string } from './fields.ts';
import { editChatCompletionSettings } from '#shared/chat-completion-presets.js';
import { replyFormatting, saveReplyFormatting } from './reply-formatting.ts';
import { writingOptions } from './writing-options.ts';
import { requestOptions, saveRequestOptions } from './request-options.ts';

export const providers = {
    openai: 'OpenAI',
    custom: 'Custom',
    ai21: 'AI21',
    aimlapi: 'AI/ML API',
    azure_openai: 'Azure OpenAI',
    chutes: 'Chutes',
    claude: 'Claude',
    workers_ai: 'Cloudflare Workers AI',
    cohere: 'Cohere',
    deepseek: 'DeepSeek',
    electronhub: 'Electron Hub',
    fireworks: 'Fireworks AI',
    makersuite: 'Google AI Studio',
    vertexai: 'Google Vertex AI',
    groq: 'Groq',
    mistralai: 'MistralAI',
    minimax: 'MiniMax',
    moonshot: 'Moonshot AI',
    nanogpt: 'NanoGPT',
    openrouter: 'OpenRouter',
    perplexity: 'Perplexity',
    pollinations: 'Pollinations',
    siliconflow: 'SiliconFlow',
    xai: 'xAI',
    zai: 'Z.AI',
};
export type Source = keyof typeof providers;
export function isSource(value: unknown): value is Source {
    return typeof value === 'string' && Object.hasOwn(providers, value);
}

export function savedSource(settings: Settings) {
    const source = (settings.oai_settings ?? settings).chat_completion_source;
    return source === 'palm' ? 'makersuite' : isSource(source) ? source : undefined;
}

export function keyName({ source, options }: ProviderDraft) {
    if (source === 'vertexai' && options.vertexai_auth_mode === 'full') return 'vertexai_service_account_json';
    if (source === 'pollinations' && options.pollinations_endpoint === 'anonymous') return '';
    return 'api_key_' + source;
}

export function proxyApproval(url: string) {
    return 'Proxy_SkipConfirm_' + getStringHash(url);
}

export function validAddress(url: string) {
    return URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol);
}

// A named preset takes precedence when the old page opens. Flat files can have just a URL.
function selectedProxy(settings: Settings): ProxyPreset {
    const saved = settings.oai_settings ?? settings;
    return (
        proxyPreset.safeParse(settings.selected_proxy).data ?? {
            name: '',
            url: saved.reverse_proxy ?? '',
            password: saved.proxy_password ?? '',
        }
    );
}

function previousModel(settings: Settings, source: Source) {
    const key = modelSetting(source);
    const saved = (settings.oai_settings ?? settings)[key];
    const id = typeof saved === 'string' ? saved : ((defaults as ModelIds)[key] ?? '');
    if (source === 'deepseek' && /^deepseek-(chat|reasoner|coder|v4-flash)$/.test(id)) return 'deepseek-flash';
    if (source === 'mistralai' && /^mistral-(medium|small)$/.test(id)) return id + '-latest';
    if (
        (source === 'makersuite' || source === 'vertexai') &&
        /^gemini-(3\.1-flash-(lite|image)|3-pro-image)-preview$/.test(id)
    )
        return id.slice(0, -8);
    return id;
}

export function selection(settings: Settings, source: Source, model: string, data: ProviderModel[] | null) {
    const saved = settings.oai_settings ?? settings;
    const sort = string(saved.openrouter_sort_models);
    const ids: ModelIds = { [modelSetting(source)]: model };
    return modelSelection(
        {
            ...ids,
            chat_completion_source: source,
            vertexai_auth_mode: string(saved.vertexai_auth_mode),
            group_models: saved.openrouter_group_models === true || !!saved.group_models,
            sort_models: ['alphabetically', 'pricing.prompt', 'context_length'].includes(sort)
                ? sort
                : (saved.sort_models ?? defaults.sort_models),
            show_external_models: !!saved.show_external_models,
        },
        data,
        defaults,
        'Use OpenRouter website setting',
    );
}

export const utilityNames = {
    wi_format: 'World Info',
    scenario_format: 'Scenario',
    personality_format: 'Personality',
    impersonation_prompt: 'Impersonate',
    group_nudge_prompt: 'Group reply',
    new_chat_prompt: 'New chat',
    new_group_chat_prompt: 'New group chat',
    new_example_chat_prompt: 'Example dialogue',
    continue_nudge_prompt: 'Continue',
    send_if_empty: 'Empty message',
};

function utilityPrompts(saved: Record<string, unknown>) {
    return Object.fromEntries(
        (Object.keys(utilityNames) as (keyof typeof utilityNames)[]).map((key) => [
            key,
            typeof saved[key] === 'string' ? saved[key] : defaults[key],
        ]),
    ) as Record<keyof typeof utilityNames, string>;
}

export function providerDraft(settings: Settings, source: Source = savedSource(settings) ?? 'custom') {
    const saved = settings.oai_settings ?? settings;
    const model = selection(settings, source, previousModel(settings, source), null).id;
    const proxy = selectedProxy(settings);
    return {
        source,
        model,
        url: saved.custom_url ?? '',
        request: requestOptions(settings, source),
        options: {
            openai_token_limit_parameter: saved.openai_token_limit_parameter ?? defaults.openai_token_limit_parameter,
            bypass_status_check: saved.bypass_status_check ?? defaults.bypass_status_check,
            azure_base_url: saved.azure_base_url ?? '',
            azure_deployment_name: saved.azure_deployment_name ?? '',
            azure_api_version: saved.azure_api_version ?? defaults.azure_api_version,
            workers_ai_account_id: String(saved.workers_ai_account_id ?? ''),
            vertexai_auth_mode: saved.vertexai_auth_mode ?? defaults.vertexai_auth_mode,
            vertexai_region: saved.vertexai_region ?? defaults.vertexai_region,
            vertexai_express_project_id: saved.vertexai_express_project_id ?? '',
            pollinations_endpoint: saved.pollinations_endpoint || defaults.pollinations_endpoint,
            siliconflow_endpoint: saved.siliconflow_endpoint || defaults.siliconflow_endpoint,
            minimax_endpoint: saved.minimax_endpoint || defaults.minimax_endpoint,
            zai_endpoint: saved.zai_endpoint || defaults.zai_endpoint,
            openrouter_allow_fallbacks: saved.openrouter_allow_fallbacks ?? defaults.openrouter_allow_fallbacks,
            openrouter_use_fallback: saved.openrouter_use_fallback ?? defaults.openrouter_use_fallback,
            openrouter_providers: [...(saved.openrouter_providers ?? [])],
            openrouter_quantizations: [...(saved.openrouter_quantizations ?? [])],
            nanogpt_provider: saved.nanogpt_provider ?? '',
            nanogpt_payg_override: saved.nanogpt_payg_override ?? defaults.nanogpt_payg_override,
        },
        writing: writingOptions(saved),
        formatting: replyFormatting(settings),
        utility: utilityPrompts(saved),
        limit: Number(saved.openai_max_tokens ?? defaults.openai_max_tokens),
        temperature: Number(saved.temp_openai ?? defaults.temp_openai),
        stream: Boolean(saved.stream_openai ?? defaults.stream_openai),
        proxy: { name: proxy.url ? proxy.name : '', url: proxy.url, password: proxy.password ?? '' },
        deleted: [] as string[],
        auto: settings.power_user?.auto_connect ?? false,
        external: saved.show_external_models ?? false,
        group: saved.openrouter_group_models === true || !!saved.group_models,
        sort: (string(saved.openrouter_sort_models) || saved.sort_models || defaults.sort_models)
            .replace('pricing.input', 'pricing.prompt')
            .replace('pricing.output', 'pricing.completion'),
    };
}
export type ProviderDraft = ReturnType<typeof providerDraft>;

export function deploymentChanged(a: ProviderDraft, b: ProviderDraft) {
    return (
        a.options.azure_base_url.trim() !== b.options.azure_base_url ||
        a.options.azure_deployment_name.trim() !== b.options.azure_deployment_name
    );
}

export function endpointChanged(a: ProviderDraft, b: ProviderDraft) {
    if (a.source !== b.source || a.proxy.url !== b.proxy.url || a.proxy.password !== b.proxy.password) return true;
    switch (a.source) {
        case 'custom':
            return a.url.trim() !== b.url || a.request.include_headers !== b.request.include_headers;
        case 'azure_openai':
            return deploymentChanged(a, b) || a.options.azure_api_version !== b.options.azure_api_version;
        case 'workers_ai':
            return a.options.workers_ai_account_id !== b.options.workers_ai_account_id;
        case 'pollinations':
            return a.options.pollinations_endpoint !== b.options.pollinations_endpoint;
        case 'siliconflow':
            return a.options.siliconflow_endpoint !== b.options.siliconflow_endpoint;
        default:
            return false;
    }
}

export function resolveProvider(settings: Settings): Record<string, unknown> {
    const saved = settings.oai_settings ?? settings;
    const source = savedSource(settings);
    if (!source) return saved;
    const proxy = selectedProxy(settings);
    return {
        ...saved,
        chat_completion_source: source,
        [modelSetting(source)]: selection(settings, source, previousModel(settings, source), null).id,
        reverse_proxy: proxy.url,
        proxy_password: proxy.password ?? '',
    };
}

export function connectionProblem(settings: Settings) {
    const source = savedSource(settings);
    if (settings.main_api !== 'openai' || !source) return 'Choose a connection in AI.';
    const saved = settings.oai_settings ?? settings;
    if (source === 'custom' && !validAddress(saved.custom_url ?? '')) return 'Enter a valid base URL in AI.';
    if (source === 'azure_openai') {
        if (!validAddress(saved.azure_base_url ?? '') || !saved.azure_deployment_name?.trim())
            return 'Enter a valid Azure URL and deployment name in AI.';
        if (!(saved.azure_api_version ?? defaults.azure_api_version).trim())
            return 'Enter the Azure API version in AI.';
    }
    if (source === 'workers_ai' && !String(saved.workers_ai_account_id ?? '').trim())
        return 'Enter your Cloudflare account ID in AI.';
    if (proxySupportedSources.includes(source)) {
        const { url } = selectedProxy(settings);
        if (url && !validAddress(url)) return 'Enter a valid proxy URL in AI.';
        if (url && fields(settings.accountStorage)[proxyApproval(url)] !== 'true')
            return 'Confirm the proxy in AI before connecting.';
    }
    return '';
}

export function presets(settings: Settings) {
    return Array.isArray(settings.proxies)
        ? settings.proxies.flatMap((item) => proxyPreset.safeParse(item).data ?? [])
        : [];
}

// Only write fields edited here. Keep the original file shape and unrecognised preset properties.
export function saveWriting(settings: Settings, draft: ProviderDraft, original: ProviderDraft) {
    const next = structuredClone(settings);
    const saved = next.oai_settings ?? next;
    if (draft.limit !== original.limit) saved.openai_max_tokens = draft.limit;
    if (draft.temperature !== original.temperature) saved.temp_openai = draft.temperature;
    if (draft.stream !== original.stream) saved.stream_openai = draft.stream;
    const previous: Record<string, unknown> = { ...original.writing, ...original.utility };
    const edits = Object.entries({ ...draft.writing, ...draft.utility }).filter(
        ([key, value]) => value !== previous[key],
    );
    editChatCompletionSettings(saved, Object.fromEntries(edits));
    saveReplyFormatting(next, draft.formatting, original.formatting);
    return next;
}

export function saveProvider(settings: Settings, draft: ProviderDraft, approved: string) {
    const original = providerDraft(settings);
    const next = saveWriting(settings, draft, original);
    const saved = next.oai_settings ?? next;
    const { source, model, proxy, deleted } = draft;
    next.main_api = 'openai';
    saved.chat_completion_source = source;
    for (const key of Object.keys(draft.options) as (keyof ProviderDraft['options'])[]) {
        const value = draft.options[key];
        if (JSON.stringify(value) !== JSON.stringify(original.options[key])) {
            Object.assign(saved, { [key]: typeof value === 'string' ? value.trim() : value });
        }
    }
    saveRequestOptions(next, source, draft.request);
    const switching = source !== savedSource(settings);
    const externalChanged = source === 'openai' && draft.external !== original.external;
    if (switching || model !== original.model || externalChanged) saved[modelSetting(source)] = model;
    if (source === 'azure_openai' && deploymentChanged(draft, original)) saved.azure_openai_model = '';
    if (source === 'custom' && (switching || draft.url !== original.url)) saved.custom_url = draft.url.trim();
    if (externalChanged) saved.show_external_models = draft.external;
    if (draft.auto !== !!next.power_user?.auto_connect)
        next.power_user = { ...next.power_user, auto_connect: draft.auto };
    if (draft.group !== original.group || draft.sort !== original.sort) {
        delete saved.openrouter_group_models;
        delete saved.openrouter_sort_models;
        saved.group_models = draft.group;
        saved.sort_models = draft.sort;
    }
    if (proxySupportedSources.includes(source)) {
        const url = proxy.url.trim();
        if (url && url === approved)
            next.accountStorage = { ...fields(settings.accountStorage), [proxyApproval(url)]: 'true' };
        if (deleted.length || JSON.stringify(proxy) !== JSON.stringify(original.proxy)) {
            const name = url ? proxy.name.trim() || url : 'None';
            const list: unknown[] = Array.isArray(next.proxies)
                ? next.proxies.filter((item) => !deleted.includes(string(fields(item).name)))
                : [];
            const index = list.findIndex((item) => fields(item).name === name);
            const selected = { ...fields(list[index]), name, url, password: url ? proxy.password : '' };
            list[index < 0 ? list.length : index] = selected;
            next.proxies = list;
            next.selected_proxy = selected;
            saved.reverse_proxy = url;
            saved.proxy_password = selected.password;
        }
    }
    return next;
}
