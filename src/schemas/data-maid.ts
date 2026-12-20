import { z } from 'zod';

const token = z.string();
const hash = z.string();
// View and finalize stringify their inputs, including a single form or query value in brackets.
const single = z.union([z.string(), z.tuple([z.string()])]);

export const dataMaid = {
    'POST /api/data-maid/report': {},
    'GET /api/data-maid/view': { query: z.looseObject({ token: single, hash: single }) },
    'POST /api/data-maid/delete': { body: z.looseObject({ token, hashes: z.array(hash) }) },
    'POST /api/data-maid/finalize': { body: z.looseObject({ token: single }) },
};
