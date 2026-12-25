import { z } from 'zod';

const file = { params: z.looseObject({ path: z.string() }) };
const page = { query: z.looseObject({}) };
const login = { query: z.looseObject({ noauto: z.string().optional() }) };

export const pages = {
    'GET /': page,
    'GET /login': login,
    'GET /old': page,
    'GET /old/login': login,
    'GET /old/callback/openrouter': page,
    'GET /next': page,
    'GET /next/login': page,
    'GET /next/callback/openrouter': page,
    'GET /callback/:source?': { params: z.looseObject({ source: z.string().optional() }), query: z.looseObject({}) },
    'GET /index.html': page,
    'GET /login.html': page,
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
