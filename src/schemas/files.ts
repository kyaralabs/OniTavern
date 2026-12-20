import { z } from 'zod';

export const files = {
    'POST /api/files/sanitize-filename': {
        body: z.looseObject({ fileName: z.union([z.string(), z.number(), z.array(z.string())]) }),
    },
    'POST /api/files/upload': { body: z.looseObject({ name: z.string(), data: z.string() }) },
    'POST /api/files/delete': { body: z.looseObject({ path: z.string() }) },
    'POST /api/files/verify': { body: z.looseObject({ urls: z.array(z.string()) }) },
};
