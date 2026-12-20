import { z } from 'zod';
import { identifier, text } from './provider-fields.ts';

export const openrouter = {
    'POST /api/openrouter/credits': {},
    'POST /api/openrouter/models/embedding': {},
    'POST /api/openrouter/models/image': {},
    'POST /api/openrouter/models/multimodal': {},
    'POST /api/openrouter/models/providers': { body: z.looseObject({ model: identifier }) },
    'POST /api/openrouter/image/generate': {
        body: z.looseObject({ model: z.string(), prompt: z.string(), aspect_ratio: text }),
    },
};
