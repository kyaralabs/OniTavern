import { z } from 'zod';
import { identifier, caption, text, numeric } from './provider-fields.ts';

const voice = { voice: text, speed: numeric.nullish(), model: text };

export const openai = {
    'POST /api/openai/caption-image': {
        body: z.looseObject({
            ...caption,
            api: z.string(),
            api_type: text,
            secret_id: text,
            server_url: text,
            custom_include_body: text,
            custom_include_headers: text,
            custom_exclude_body: text,
            workers_ai_account_id: identifier.nullish(),
            pollinations_endpoint: text,
            zai_endpoint: text,
        }),
    },
    'POST /api/openai/generate-voice': { body: z.looseObject({ ...voice, text: z.string(), instructions: text }) },
    'POST /api/openai/custom/generate-voice': {
        body: z.looseObject({ ...voice, provider_endpoint: z.string(), input: text, response_format: text }),
    },
    'POST /api/openai/generate-image': { body: z.looseObject({}) },
    'POST /api/openai/electronhub/models': {},
    'POST /api/openai/chutes/models/embedding': {},
    'POST /api/openai/nanogpt/models/embedding': {},
    'POST /api/openai/siliconflow/models/embedding': { body: z.looseObject({ siliconflow_endpoint: text }) },
    'POST /api/openai/workers-ai/models/embedding': { body: z.looseObject({ workers_ai_account_id: identifier }) },
};
