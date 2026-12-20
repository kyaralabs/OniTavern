import { z } from 'zod';
import { fields } from './fields.ts';

const identity = { apiId: z.enum(['openai', 'reasoning']), name: z.string() };

export const presets = {
    'POST /api/presets/save': { body: fields({ ...identity, preset: z.looseObject({}) }) },
    'POST /api/presets/delete': { body: fields(identity) },
    'POST /api/presets/restore': { body: fields(identity) },
};
