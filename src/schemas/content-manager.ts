import { z } from 'zod';

const source = z.looseObject({ url: z.string() });

export const contentManager = {
    'POST /api/content/importurl': { body: source },
    'POST /api/content/importuuid': { body: source },
};
