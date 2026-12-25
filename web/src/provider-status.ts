import type { ProviderModel } from '#shared/chat-completion-models.ts';
import { default_settings, proxySupportedSources } from '#shared/generation-parameters.ts';
import type { z } from 'zod';
import type { Requests } from '../../shared/contracts/responses.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import { string } from './fields.ts';
import { isSource, resolveProvider } from './providers.ts';

export type { ProviderModel };

const route = 'POST /api/backends/chat-completions/status';

export function canCheck(source: string) {
    return isSource(source) && !['claude', 'ai21', 'vertexai', 'perplexity', 'zai', 'minimax'].includes(source);
}

export async function checkConnection(
    settings: Settings,
    signal: AbortSignal,
): Promise<{ models: ProviderModel[] | null; bypass: boolean }> {
    const saved = resolveProvider(settings);
    const source = string(saved.chat_completion_source);
    const skipped = { models: null, bypass: true };
    if (!canCheck(source)) return skipped;

    const body: z.input<Requests[typeof route]['body']> = { chat_completion_source: source };
    if (proxySupportedSources.includes(source) && saved.reverse_proxy) {
        body.reverse_proxy = string(saved.reverse_proxy);
        body.proxy_password = string(saved.proxy_password);
    }
    if (source === 'custom') {
        body.custom_url = string(saved.custom_url);
        body.custom_include_headers = string(saved.custom_include_headers);
        if (body.custom_include_headers.includes('{{')) {
            throw new Error('Custom headers use chat macros. Send a message to test this connection.');
        }
    } else if (source === 'azure_openai') {
        body.azure_base_url = string(saved.azure_base_url);
        body.azure_deployment_name = string(saved.azure_deployment_name);
        body.azure_api_version = string(saved.azure_api_version ?? default_settings.azure_api_version);
    } else if (source === 'workers_ai') {
        body.workers_ai_account_id = String(saved.workers_ai_account_id ?? '');
    } else if (source === 'siliconflow') {
        body.siliconflow_endpoint = string(saved.siliconflow_endpoint) || default_settings.siliconflow_endpoint;
    } else if (source === 'pollinations') {
        body.pollinations_endpoint = string(saved.pollinations_endpoint) || default_settings.pollinations_endpoint;
    }

    try {
        const reply = await api(route, { body, signal });
        if ('error' in reply) {
            if (reply.bypass) return skipped;
            throw new Error('The provider could not list models. Check the connection and try again.');
        }
        return { models: 'data' in reply ? reply.data.filter((model) => model !== null) : null, bypass: false };
    } catch (error) {
        signal.throwIfAborted();
        // A Custom server can support chat without implementing /models.
        if (source === 'custom' || (source === 'openai' && saved.bypass_status_check)) return skipped;
        throw error;
    }
}
