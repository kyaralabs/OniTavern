import { z } from 'zod';

export const search = {
    'POST /api/search/visit': {
        body: z.looseObject({ url: z.string(), html: z.union([z.boolean(), z.number(), z.string()]).nullish() }),
    },
};
