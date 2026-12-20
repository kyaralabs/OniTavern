import { z } from 'zod';
import { fields } from './fields.ts';

export const pages = {
    'GET /': { query: z.looseObject({}) },
    'GET /login': { query: z.looseObject({ noauto: z.string().optional() }) },
    'GET /callback/:source?': { params: fields({ source: z.string().optional() }), query: z.looseObject({}) },
    'GET /lib.js': {},
    'GET /csrf-token': {},
    'POST /api/ping': { query: fields({ extend: z.string().optional() }) },
};

const file = { params: fields({ path: z.string() }) };

export const resources = {
    'GET /version': {},
    'ALL /assets/*': file,
    'ALL /backgrounds/*': file,
    'ALL /characters/*': file,
    'ALL /user%20avatars/*': file,
    'ALL /user/files/*': file,
    'ALL /user/images/*': file,
};
