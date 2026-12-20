import { z } from 'zod';
import { fields } from './fields.ts';

export const search = {
    'POST /api/search/visit': { body: fields({ url: z.string(), html: z.boolean().optional() }) },
};
