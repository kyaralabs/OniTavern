import { z } from 'zod';

export const stats = {
    'POST /api/stats/get': {},
    'POST /api/stats/recreate': {},
    'POST /api/stats/update': { body: z.looseObject({ timestamp: z.number().optional() }) },
};
