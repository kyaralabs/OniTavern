import { z } from 'zod';

const backup = z.looseObject({ name: z.string() });

export const backups = {
    'POST /api/backups/chat/get': {},
    'POST /api/backups/chat/download': { body: backup },
    'POST /api/backups/chat/delete': { body: backup },
};
