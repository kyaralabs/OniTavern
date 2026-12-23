import { character_names_behavior } from './chat-completion-history.js';
import { modelSetting } from './chat-completion-models.js';
import { custom_prompt_post_processing_types, default_settings } from './generation-parameters.js';
import { chat_completion_sources } from './prompt-constants.js';
import { chatCompletionDefaultPrompts } from './prompt-defaults.js';
import { migratePromptFields } from './settings.js';

export const sensitiveFields = [
    'reverse_proxy',
    'proxy_password',
    'custom_url',
    'custom_include_body',
    'custom_exclude_body',
    'custom_include_headers',
    'vertexai_region',
    'vertexai_express_project_id',
    'azure_base_url',
    'azure_deployment_name',
    'workers_ai_account_id',
];

/**
 * The order matters when the current page applies a preset through its controls.
 * @type {Record<string, [setting: string, isConnection: boolean]>}
 */
export const presetFields = {
    chat_completion_source: ['chat_completion_source', true],
    temperature: ['temp_openai', false],
    frequency_penalty: ['freq_pen_openai', false],
    presence_penalty: ['pres_pen_openai', false],
    top_p: ['top_p_openai', false],
    top_k: ['top_k_openai', false],
    top_a: ['top_a_openai', false],
    min_p: ['min_p_openai', false],
    repetition_penalty: ['repetition_penalty_openai', false],
    max_context_unlocked: ['max_context_unlocked', false],
    group_models: ['group_models', true],
    sort_models: ['sort_models', true],
    openrouter_use_fallback: ['openrouter_use_fallback', true],
    openrouter_providers: ['openrouter_providers', true],
    openrouter_quantizations: ['openrouter_quantizations', true],
    openrouter_allow_fallbacks: ['openrouter_allow_fallbacks', true],
    openrouter_middleout: ['openrouter_middleout', true],
    tool_reasoning_mode: ['tool_reasoning_mode', false],
    siliconflow_endpoint: ['siliconflow_endpoint', true],
    minimax_endpoint: ['minimax_endpoint', true],
    nanogpt_provider: ['nanogpt_provider', true],
    nanogpt_payg_override: ['nanogpt_payg_override', true],
    pollinations_endpoint: ['pollinations_endpoint', true],
    custom_url: ['custom_url', true],
    custom_include_body: ['custom_include_body', true],
    custom_exclude_body: ['custom_exclude_body', true],
    custom_include_headers: ['custom_include_headers', true],
    custom_prompt_post_processing: ['custom_prompt_post_processing', true],
    zai_endpoint: ['zai_endpoint', true],
    workers_ai_account_id: ['workers_ai_account_id', true],
    openai_max_context: ['openai_max_context', false],
    openai_token_limit_parameter: ['openai_token_limit_parameter', true],
    openai_max_tokens: ['openai_max_tokens', false],
    names_behavior: ['names_behavior', false],
    send_if_empty: ['send_if_empty', false],
    impersonation_prompt: ['impersonation_prompt', false],
    new_chat_prompt: ['new_chat_prompt', false],
    new_group_chat_prompt: ['new_group_chat_prompt', false],
    new_example_chat_prompt: ['new_example_chat_prompt', false],
    continue_nudge_prompt: ['continue_nudge_prompt', false],
    reverse_proxy: ['reverse_proxy', true],
    wi_format: ['wi_format', false],
    scenario_format: ['scenario_format', false],
    personality_format: ['personality_format', false],
    group_nudge_prompt: ['group_nudge_prompt', false],
    stream_openai: ['stream_openai', false],
    prompts: ['prompts', false],
    prompt_order: ['prompt_order', false],
    show_external_models: ['show_external_models', true],
    proxy_password: ['proxy_password', true],
    assistant_prefill: ['assistant_prefill', false],
    assistant_impersonation: ['assistant_impersonation', false],
    use_sysprompt: ['use_sysprompt', false],
    vertexai_auth_mode: ['vertexai_auth_mode', true],
    vertexai_region: ['vertexai_region', true],
    vertexai_express_project_id: ['vertexai_express_project_id', true],
    squash_system_messages: ['squash_system_messages', false],
    media_inlining: ['media_inlining', false],
    inline_image_quality: ['inline_image_quality', false],
    continue_prefill: ['continue_prefill', false],
    continue_postfix: ['continue_postfix', false],
    function_calling: ['function_calling', false],
    tool_call_recurse_limit: ['tool_call_recurse_limit', false],
    show_thoughts: ['show_thoughts', false],
    reasoning_effort: ['reasoning_effort', false],
    verbosity: ['verbosity', false],
    enable_web_search: ['enable_web_search', false],
    seed: ['seed', false],
    n: ['n', false],
    bypass_status_check: ['bypass_status_check', true],
    request_images: ['request_images', false],
    request_image_aspect_ratio: ['request_image_aspect_ratio', false],
    request_image_resolution: ['request_image_resolution', false],
    azure_base_url: ['azure_base_url', true],
    azure_deployment_name: ['azure_deployment_name', true],
    azure_api_version: ['azure_api_version', true],
    extensions: ['extensions', false],
};

for (const source of Object.values(chat_completion_sources)) {
    const key = modelSetting(source);
    presetFields[key] = [key, true];
}

/** @param {Record<string, any>} settings */
function migrations(settings) {
    return [
        {
            oldKey: 'names_in_completion',
            oldValue: true,
            newKey: 'names_behavior',
            newValue: character_names_behavior.COMPLETION,
        },
        {
            oldKey: 'chat_completion_source',
            oldValue: 'palm',
            newKey: 'chat_completion_source',
            newValue: chat_completion_sources.MAKERSUITE,
        },
        {
            oldKey: 'custom_prompt_post_processing',
            oldValue: custom_prompt_post_processing_types.CLAUDE,
            newKey: 'custom_prompt_post_processing',
            newValue: custom_prompt_post_processing_types.MERGE,
        },
        { oldKey: 'ai21_model', oldValue: /^j2-/, newKey: 'ai21_model', newValue: 'jamba-large' },
        {
            oldKey: 'google_model',
            oldValue: 'gemini-3.1-flash-lite-preview',
            newKey: 'google_model',
            newValue: 'gemini-3.1-flash-lite',
        },
        {
            oldKey: 'vertexai_model',
            oldValue: 'gemini-3.1-flash-lite-preview',
            newKey: 'vertexai_model',
            newValue: 'gemini-3.1-flash-lite',
        },
        {
            oldKey: 'google_model',
            oldValue: 'gemini-3.1-flash-image-preview',
            newKey: 'google_model',
            newValue: 'gemini-3.1-flash-image',
        },
        {
            oldKey: 'vertexai_model',
            oldValue: 'gemini-3.1-flash-image-preview',
            newKey: 'vertexai_model',
            newValue: 'gemini-3.1-flash-image',
        },
        {
            oldKey: 'google_model',
            oldValue: 'gemini-3-pro-image-preview',
            newKey: 'google_model',
            newValue: 'gemini-3-pro-image',
        },
        {
            oldKey: 'vertexai_model',
            oldValue: 'gemini-3-pro-image-preview',
            newKey: 'vertexai_model',
            newValue: 'gemini-3-pro-image',
        },
        { oldKey: 'image_inlining', oldValue: false, newKey: 'media_inlining', newValue: false },
        { oldKey: 'image_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'video_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'audio_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'claude_use_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'use_makersuite_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        {
            oldKey: 'mistralai_model',
            oldValue: /^(mistral-medium|mistral-small)$/,
            newKey: 'mistralai_model',
            newValue: settings.mistralai_model + '-latest',
        },
        {
            oldKey: 'deepseek_model',
            oldValue: /^deepseek-(chat|reasoner|coder|v4-flash)$/,
            newKey: 'deepseek_model',
            newValue: 'deepseek-flash',
        },
        {
            oldKey: 'openrouter_sort_models',
            oldValue: /^(alphabetically|pricing\.prompt|context_length)$/,
            newKey: 'sort_models',
            newValue: settings.openrouter_sort_models,
        },
        { oldKey: 'openrouter_group_models', oldValue: true, newKey: 'group_models', newValue: true },
    ];
}

/**
 * Edit only the supplied settings. Old aliases take priority on load, so
 * retire those for the edited fields without migrating an unrelated provider.
 * @param {Record<string, unknown>} settings
 * @param {Record<string, unknown>} edits
 */
export function editChatCompletionSettings(settings, edits) {
    for (const { oldKey, newKey } of migrations(settings)) {
        if (oldKey !== newKey && Object.hasOwn(edits, newKey)) delete settings[oldKey];
    }
    Object.assign(settings, edits);
}

/** @param {Record<string, any>} settings */
export function migrateChatCompletionSettings(settings) {
    if (
        Object.hasOwn(settings, 'openai_token_limit_parameter') &&
        !['auto', 'max_tokens', 'max_completion_tokens'].includes(settings.openai_token_limit_parameter)
    ) {
        settings.openai_token_limit_parameter = default_settings.openai_token_limit_parameter;
    }
    for (const migration of migrations(settings)) {
        if (Object.hasOwn(settings, migration.oldKey)) {
            const shouldMigrate =
                migration.oldValue instanceof RegExp
                    ? migration.oldValue.test(settings[migration.oldKey])
                    : settings[migration.oldKey] === migration.oldValue;
            if (shouldMigrate) {
                settings[migration.newKey] = migration.newValue;
            }
            if (migration.oldKey !== migration.newKey) {
                delete settings[migration.oldKey];
            }
        }
    }
}

/**
 * The startup preset can be edited before it has ever been applied.
 * @param {string} name
 * @param {Record<string, unknown>} [original]
 */
export function readChatCompletionPreset(name, original) {
    const preset = structuredClone(original ?? {});
    migrateChatCompletionSettings(preset);
    const migrated = name !== 'Default' && migratePromptFields(preset, chatCompletionDefaultPrompts.prompts);
    return { preset, migrated };
}
