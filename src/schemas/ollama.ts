import { z } from 'zod';
import { identifier, text } from './provider-fields.ts';

export const ollama = {
    'POST /api/ollama/caption-image': {
        body: z.looseObject({ server_url: z.string(), model: z.string(), prompt: text, image: text }),
    },
    'POST /api/ollama/download': { body: z.looseObject({ name: identifier, api_server: z.string() }) },
};
