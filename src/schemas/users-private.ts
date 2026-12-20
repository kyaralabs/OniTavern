import { z } from 'zod';

const handle = z.string();
const password = z.string().nullish();

export const usersPrivate = {
    'GET /api/users/me': {},
    'POST /api/users/logout': {},
    'POST /api/users/backup': { body: z.looseObject({ handle }) },
    'POST /api/users/change-avatar': { body: z.looseObject({ handle, avatar: z.string() }) },
    'POST /api/users/change-name': { body: z.looseObject({ handle, name: z.string() }) },
    'POST /api/users/change-password': {
        body: z.looseObject({ handle, oldPassword: password, newPassword: password }),
    },
    'POST /api/users/reset-settings': { body: z.looseObject({ password }) },
    'POST /api/users/reset-step1': {},
    'POST /api/users/reset-step2': { body: z.looseObject({ code: z.string(), password }) },
};
