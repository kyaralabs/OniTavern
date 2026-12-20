import { z } from 'zod';
import { fields } from './fields.ts';

const token = z.string();
const hash = z.string();

export const dataMaid = {
    'POST /api/data-maid/report': {},
    'GET /api/data-maid/view': { query: fields({ token, hash }) },
    'POST /api/data-maid/delete': { body: fields({ token, hashes: z.array(hash) }) },
    'POST /api/data-maid/finalize': { body: fields({ token }) },
};
