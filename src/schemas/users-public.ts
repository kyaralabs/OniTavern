import { z } from 'zod';

const handle = z.string();
export const usersPublic = {
    'POST /api/users/list': {},
    'POST /api/users/login': { body: z.looseObject({ handle, password: z.string().nullish() }) },
    'POST /api/users/recover-step1': { body: z.looseObject({ handle }) },
    'POST /api/users/recover-step2': {
        body: z.looseObject({ handle, code: z.string(), newPassword: z.string().nullish() }),
    },
};
