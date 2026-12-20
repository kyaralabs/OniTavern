import { z } from 'zod';

export const kobold = {
    'POST /api/backends/kobold/embed': {
        body: z.looseObject({ server: z.string(), items: z.union([z.string(), z.array(z.string())]).nullish() }),
    },
};
