import { z } from 'zod';

export const pages = {
    'GET /': { query: z.looseObject({}) },
    'GET /login': { query: z.looseObject({ noauto: z.string().optional() }) },
    'GET /callback/:source?': { params: z.looseObject({ source: z.string().optional() }), query: z.looseObject({}) },
    'GET /index.html': { query: z.looseObject({}) },
    'GET /login.html': { query: z.looseObject({}) },
    'GET /_app/*': { params: z.looseObject({ path: z.string() }) },
    'GET /lib.js': {},
    'GET /csrf-token': {},
    'POST /api/ping': { query: z.looseObject({ extend: z.string().optional() }) },
};

const file = { params: z.looseObject({ path: z.string() }) };

export const resources = {
    'GET /version': {},
    'ALL /assets/*': file,
    'ALL /backgrounds/*': file,
    'ALL /characters/*': file,
    'ALL /user%20avatars/*': file,
    'ALL /user/files/*': file,
    'ALL /user/images/*': file,
};
