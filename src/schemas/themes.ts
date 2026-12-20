import { z } from 'zod';

const named = z.looseObject({ name: z.union([z.string(), z.number()]) });
export const themes = {
    'POST /api/themes/save': { body: named },
    'POST /api/themes/delete': { body: named },
};
