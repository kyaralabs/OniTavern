import { z } from 'zod';

export const thumbnails = {
    'GET /thumbnail': {
        query: z.looseObject({ file: z.string(), t: z.string().optional(), type: z.enum(['bg', 'avatar', 'persona']) }),
    },
};
