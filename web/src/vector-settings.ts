import { extension_prompt_roles, extension_prompt_types } from '#shared/prompt-constants.js';
import { migrateVectorsSource } from '#shared/removed-sources.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { ChatRows } from './chat.ts';
import { extensionHost } from './extension-host.svelte.ts';
import { fields, type Fields } from './fields.ts';
import type { VectorApi } from './vector-api.ts';

const defaults = {
    // For both
    source: '',
    server_url: '',
    include_wi: false,
    ollama_model: 'mxbai-embed-large',
    ollama_keep: false,
    llamacpp_model: '',
    vllm_model: '',
    summarize: false,
    summarize_sent: false,
    summary_prompt:
        'Ignore previous instructions. Summarize the most important parts of the message. Limit yourself to 250 words or less. Your response should include nothing but the summary.',
    summary_retries: 2,
    summary_threshold: 200,
    force_chunk_delimiter: '',

    // For chats
    enabled_chats: false,
    keep_hidden: false,
    template: 'Past events:\n{{text}}',
    depth: 2,
    position: extension_prompt_types.IN_PROMPT,
    protect: 5,
    insert: 3,
    query: 2,
    message_chunk_size: 400,
    score_threshold: 0.25,

    // For files
    enabled_files: false,
    size_threshold: 10,
    chunk_size: 5000,
    chunk_count: 2,
    overlap_percent: 0,
    only_custom_boundary: false,

    // For Data Bank
    size_threshold_db: 5,
    chunk_size_db: 2500,
    chunk_count_db: 5,
    overlap_percent_db: 0,
    file_template_db: 'Related information:\n{{text}}',
    file_position_db: extension_prompt_types.IN_PROMPT,
    file_depth_db: 4,
    file_depth_role_db: extension_prompt_roles.SYSTEM,

    // For World Info
    enabled_world_info: false,
    enabled_for_all: false,
    max_entries: 5,
};

export type VectorSettings = typeof defaults;
export type VectorContext = {
    saved: Settings;
    settings: VectorSettings;
    metadata: Fields;
    avatar: string;
    api: VectorApi;
    signal: AbortSignal;
    queryText: (chat: ChatRows) => string;
    expand: (template: string, text: string) => string;
};

// Defaults are for reads only. An omitted provider model can identify an existing index.
export function storedVectors(saved: Settings) {
    const stored = { ...fields(fields(saved.extension_settings).vectors) };
    migrateVectorsSource(stored);
    return stored;
}

export function vectorSettings(saved: Settings): VectorSettings {
    return { ...defaults, ...storedVectors(saved) };
}

export function vectorsEnabled(saved: Settings) {
    const disabled = fields(saved.extension_settings).disabledExtensions;
    return extensionHost.enabled && (!Array.isArray(disabled) || !disabled.includes('vectors'));
}
