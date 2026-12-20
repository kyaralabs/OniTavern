import { z } from 'zod';
import { caption } from './provider-fields.ts';

export const anthropic = {
    'POST /api/anthropic/caption-image': { body: z.looseObject({ ...caption, model: z.string() }) },
};
