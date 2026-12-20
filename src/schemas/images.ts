import { z } from 'zod';

// The list handler accepts a numeric selector in either JSON or form data.
const mediaType = z.union([z.number(), z.string().refine((value) => Number.isFinite(Number(value)))]);
const folder = z.string().optional();
export const images = {
    'POST /api/images/upload': {
        body: z.looseObject({
            image: z.string(),
            format: z.string(),
            filename: z.string().nullish(),
            ch_name: z.string().nullish(),
        }),
    },
    'POST /api/images/delete': { body: z.looseObject({ path: z.string() }) },
    'POST /api/images/list/:folder?': {
        params: z.looseObject({ folder }),
        body: z.looseObject({
            folder,
            type: mediaType.nullish(),
            sortField: z.string().nullish(),
            sortOrder: z.string().nullish(),
        }),
    },
    'POST /api/images/folders': {},
};
