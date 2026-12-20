import { z } from 'zod';
import { upload } from './upload.ts';

const name = z.string();
const label = z.string();
const spriteName = z.string().optional();

export const sprites = {
    'GET /api/sprites/get': { query: z.looseObject({ name: z.union([name, z.array(name)]) }) },
    'POST /api/sprites/delete': {
        body: z
            .looseObject({ name, label: label.optional(), spriteName })
            .refine((input) => input.spriteName !== undefined || input.label !== undefined, { path: ['label'] }),
    },
    'POST /api/sprites/upload': { body: z.looseObject({ name, label, spriteName }), file: upload },
    'POST /api/sprites/upload-zip': { body: z.looseObject({ name }), file: upload },
};
