import { z } from 'zod';
import { identifier } from './provider-fields.ts';

export const nanogpt = {
    'POST /api/nanogpt/credits': {},
    'POST /api/nanogpt/models/providers': { body: z.looseObject({ model: identifier }) },
};
