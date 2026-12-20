import { z } from 'zod';

const identity = { apiId: z.string(), name: z.string() };

export const presets = {
    'POST /api/presets/save': { body: z.looseObject({ ...identity, preset: z.unknown().nonoptional() }) },
    'POST /api/presets/delete': { body: z.looseObject(identity) },
    'POST /api/presets/restore': { body: z.looseObject(identity) },
};
