import { z } from 'zod';

const handle = z.string();
const boolean = z.union([z.boolean(), z.string(), z.number()]).nullish();
const flag = { body: z.looseObject({ handle }) };
export const usersAdmin = {
    'POST /api/users/get': {},
    'POST /api/users/enable': flag,
    'POST /api/users/disable': flag,
    'POST /api/users/promote': flag,
    'POST /api/users/demote': flag,
    'POST /api/users/create': {
        body: z.looseObject({
            handle,
            name: z.string(),
            password: z.string().nullish(),
            admin: boolean,
        }),
    },
    'POST /api/users/delete': { body: z.looseObject({ handle, purge: boolean }) },
    'POST /api/users/slugify': { body: z.looseObject({ text: z.union([z.string(), z.number()]) }) },
};
