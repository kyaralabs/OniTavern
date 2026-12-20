import { z } from 'zod';

const named = z.looseObject({ name: z.union([z.string(), z.number()]) });
export const quickReplies = {
    'POST /api/quick-replies/save': {
        body: named,
    },
    'POST /api/quick-replies/delete': { body: named },
};
