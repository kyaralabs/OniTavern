import { z } from 'zod';

const file = { params: z.looseObject({ path: z.string() }) };
const login = { query: z.looseObject({ noauto: z.string().optional() }) };

export const pages = {
    'GET /': { query: z.looseObject({}) },
    'GET /next': { query: z.looseObject({}) },
    'GET /login': login,
    'GET /next/login': login,
    'GET /next/callback/openrouter': { query: z.looseObject({}) },
    'GET /callback/:source?': { params: z.looseObject({ source: z.string().optional() }), query: z.looseObject({}) },
    'GET /index.html': { query: z.looseObject({}) },
    'GET /login.html': { query: z.looseObject({}) },
    'GET /_app/ui/*': file,
    'GET /_app/*': file,
    'GET /lib.js': {},
    'GET /csrf-token': {},
    'POST /api/ping': { query: z.looseObject({ extend: z.string().optional() }) },
};

export const resources = {
    'GET /version': {},
    'ALL /assets/*': file,
    'ALL /backgrounds/*': file,
    'ALL /characters/*': file,
    'ALL /user%20avatars/*': file,
    'ALL /user/files/*': file,
    'ALL /user/images/*': file,
};
