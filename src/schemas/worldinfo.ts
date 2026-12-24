import { z } from 'zod';
import { upload } from './upload.ts';

const name = z.union([z.string(), z.number()]);
// The server stores entries from several card formats without interpreting the fields.
// Keep their user-defined keys and any extension data opaque.
const entries = z.union([z.looseObject({}), z.array(z.unknown())]);
export const worldinfo = {
    'POST /api/worldinfo/get': { body: z.looseObject({ name }) },
    'POST /api/worldinfo/delete': { body: z.looseObject({ name }) },
    'POST /api/worldinfo/import': { file: upload, body: z.looseObject({ convertedData: z.string().optional() }) },
    'POST /api/worldinfo/rename': {
        body: z.object({ name: z.string(), newName: z.string(), data: z.looseObject({ entries }) }),
    },
    'POST /api/worldinfo/edit': { body: z.looseObject({ name, data: z.looseObject({ entries }) }) },
};
