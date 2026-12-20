import { z } from 'zod';
import { fields } from './fields.ts';

export const quickReplies = {
    'POST /api/quick-replies/save': {
        body: z.looseObject({ name: z.string(), qrList: z.array(z.looseObject({})).optional() }),
    },
    'POST /api/quick-replies/delete': { body: fields({ name: z.string() }) },
};
