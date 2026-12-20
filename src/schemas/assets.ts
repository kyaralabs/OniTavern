import { z } from 'zod';

const name = z.enum(['bgm', 'ambient', 'blip', 'live2d', 'vrm', 'character', 'temp']);
const category = z.union([name, z.tuple([name])]);
const filename = z.string();

export const assets = {
    'POST /api/assets/get': {},
    'POST /api/assets/download': { body: z.looseObject({ url: z.string(), category, filename }) },
    'POST /api/assets/delete': { body: z.looseObject({ category, filename }) },
    'POST /api/assets/character': { query: z.looseObject({ name: z.string(), category }) },
};
