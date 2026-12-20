import { z } from 'zod';
import { fields } from './fields.ts';

const backup = fields({ name: z.string() });

export const backups = {
    'POST /api/backups/chat/get': {},
    'POST /api/backups/chat/download': { body: backup },
    'POST /api/backups/chat/delete': { body: backup },
};
