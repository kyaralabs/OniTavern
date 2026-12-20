import { z } from 'zod';
import { fields } from './fields.ts';

export const themes = {
    'POST /api/themes/save': { body: z.looseObject({ name: z.string() }) },
    'POST /api/themes/delete': { body: fields({ name: z.string() }) },
};
