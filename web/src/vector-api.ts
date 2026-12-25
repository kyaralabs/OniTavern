import { default_settings as defaults } from '#shared/generation-parameters.js';
import type { Reply } from '../../shared/contracts/responses.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { VectorOptions } from '../../src/schemas/vectors.ts';
import { api } from './api.ts';
import { fields } from './fields.ts';
import { vectorSettings } from './vector-settings.ts';

export type VectorItem = Reply<'POST /api/vector/query'>['metadata'][number];
export type VectorApi = ReturnType<typeof vectorApi>;

export function vectorApi(saved: Settings, signal?: AbortSignal) {
    const settings = vectorSettings(saved);
    const { source, server_url: server, score_threshold: threshold } = settings;
    const chat = saved.oai_settings ?? saved;
    // Missing model fields must stay absent. Some older indexes used the omitted
    // model as the collection folder name, even when the picker showed a default.
    const stored = fields(fields(saved.extension_settings).vectors);
    const selected = stored[(source === 'palm' || source === 'vertexai' ? 'google' : source) + '_model'];
    const model = typeof selected === 'string' ? selected : undefined;
    let keys: Reply<'POST /api/secrets/read'> | undefined;

    async function options(items: string[] = []): Promise<VectorOptions> {
        if (!source) throw new Error('Choose a vector source in the current interface.');
        if (['llamacpp', 'vllm', 'ollama', 'koboldcpp'].includes(source)) {
            if (!server) throw new Error('Vector Storage needs a server URL.');
            if (source === 'koboldcpp') {
                // Even list and delete need the model reported by the embeddings server.
                const data = await api('POST /api/backends/kobold/embed', { signal, body: { server, items } });
                if (data.embeddings.length !== items.length) throw new Error('Missing KoboldCpp embeddings.');
                const embeddings = Object.fromEntries(
                    items.map((text, i) => {
                        const row = data.embeddings[i];
                        if (!row.length) throw new Error('Invalid KoboldCpp embedding.');
                        return [text, row];
                    }),
                );
                return { source, model: data.model, embeddings };
            }
            if (source === 'ollama') {
                if (!settings.ollama_model) throw new Error('Vector Storage needs an Ollama model.');
                return { source, model, apiUrl: server, keep: !!settings.ollama_keep };
            }
            if (source === 'vllm' && !settings.vllm_model) throw new Error('Vector Storage needs a vLLM model.');
            return { source, model: source === 'vllm' ? settings.vllm_model : settings.llamacpp_model, apiUrl: server };
        }

        const key = source === 'palm' ? 'makersuite' : source === 'mistral' ? 'mistralai' : source;
        keys ??= await api('POST /api/secrets/read', { signal });
        if (!keys['api_key_' + key] && !(source === 'vertexai' && keys.vertexai_service_account_json))
            throw new Error('Vector Storage needs an API key for ' + source + '.');

        switch (source) {
            case 'palm':
                return { source, model, api: 'makersuite' };
            case 'vertexai':
                return {
                    source,
                    model,
                    api: 'vertexai',
                    vertexai_auth_mode: chat.vertexai_auth_mode ?? defaults.vertexai_auth_mode,
                    vertexai_region: chat.vertexai_region ?? defaults.vertexai_region,
                    vertexai_express_project_id:
                        chat.vertexai_express_project_id ?? defaults.vertexai_express_project_id,
                };
            case 'siliconflow':
                return {
                    source,
                    model,
                    siliconflow_endpoint: chat.siliconflow_endpoint ?? defaults.siliconflow_endpoint,
                };
            case 'workers_ai':
                if (!chat.workers_ai_account_id) throw new Error('Vector Storage needs a Workers AI account ID.');
                return { source, model: model || '@cf/baai/bge-m3', workers_ai_account_id: chat.workers_ai_account_id };
            case 'mistral':
            case 'nomicai':
                return { source };
            default:
                return { source, model };
        }
    }

    async function search(searchText: string, topK: number, score?: number | null) {
        return { ...(await options([searchText])), searchText, topK, threshold: score ?? threshold };
    }

    return {
        async list(collectionId: string) {
            return api('POST /api/vector/list', { signal, body: { ...(await options()), collectionId } });
        },
        async insert(collectionId: string, items: VectorItem[]) {
            const args = await options(items.map((item) => item.text));
            await api('POST /api/vector/insert', { signal, body: { ...args, collectionId, items } });
        },
        async delete(collectionId: string, hashes: number[]) {
            await api('POST /api/vector/delete', { signal, body: { ...(await options()), collectionId, hashes } });
        },
        async purge(collectionId: string) {
            await api('POST /api/vector/purge', { signal, body: { collectionId } });
        },
        async query(collectionId: string, searchText: string, topK: number, score?: number | null) {
            const args = await search(searchText, topK, score);
            return api('POST /api/vector/query', { signal, body: { ...args, collectionId } });
        },
        async queryMulti(collectionIds: string[], searchText: string, topK: number, score?: number | null) {
            const args = await search(searchText, topK, score);
            return api('POST /api/vector/query-multi', { signal, body: { ...args, collectionIds } });
        },
    };
}
