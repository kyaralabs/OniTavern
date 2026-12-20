import { z } from 'zod';
import { fields } from './fields.ts';

const handle = z.string();
const flag = { body: fields({ handle }) };
export const usersAdmin = {
    'POST /api/users/get': {},
    'POST /api/users/enable': flag,
    'POST /api/users/disable': flag,
    'POST /api/users/promote': flag,
    'POST /api/users/demote': flag,
    'POST /api/users/create': {
        body: fields({
            handle,
            name: z.string(),
            password: z.string().optional(),
            admin: z.boolean().optional(),
        }),
    },
    'POST /api/users/delete': { body: fields({ handle, purge: z.boolean().optional() }) },
    'POST /api/users/slugify': { body: fields({ text: z.string() }) },
};
