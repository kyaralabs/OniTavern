import { z } from 'zod';
import { fields } from './fields.ts';

const handle = z.string();
export const usersPublic = {
    'POST /api/users/list': {},
    'POST /api/users/login': { body: fields({ handle, password: z.string().optional() }) },
    'POST /api/users/recover-step1': { body: fields({ handle }) },
    'POST /api/users/recover-step2': { body: fields({ handle, code: z.string(), newPassword: z.string() }) },
};
