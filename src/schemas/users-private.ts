import { z } from 'zod';
import { fields } from './fields.ts';

const handle = z.string();
const password = z.string().optional();

export const usersPrivate = {
    'GET /api/users/me': {},
    'POST /api/users/logout': {},
    'POST /api/users/backup': { body: fields({ handle }) },
    'POST /api/users/change-avatar': { body: fields({ handle, avatar: z.string() }) },
    'POST /api/users/change-name': { body: fields({ handle, name: z.string() }) },
    'POST /api/users/change-password': { body: fields({ handle, oldPassword: password, newPassword: z.string() }) },
    'POST /api/users/reset-settings': { body: fields({ password }) },
    'POST /api/users/reset-step1': {},
    'POST /api/users/reset-step2': { body: fields({ code: z.string(), password }) },
};
