import { z } from 'zod';
import { caption, proxy, text, numeric, flag, identifier } from './provider-fields.ts';

const connection = {
    ...proxy,
    api: text,
    vertexai_auth_mode: text,
    vertexai_region: text,
    vertexai_express_project_id: text,
};

export type GoogleConnection = z.input<z.ZodObject<typeof connection>>;

export const google = {
    'POST /api/google/list-native-voices': {},
    'POST /api/google/generate-native-tts': {
        body: z.looseObject({ ...connection, model: z.string(), voice: text, text: z.string() }),
    },
    'POST /api/google/caption-image': { body: z.looseObject({ ...connection, ...caption }) },
    'POST /api/google/generate-image': {
        body: z.looseObject({
            ...connection,
            prompt: text,
            model: text,
            seed: numeric.nullish(),
            enhance: flag,
            negative_prompt: text,
            aspect_ratio: identifier.nullish(),
        }),
    },
};
