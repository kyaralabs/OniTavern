import { z } from 'zod';
import { crop, upload } from './upload.ts';

export const avatars = {
    'POST /api/avatars/get': {},
    'POST /api/avatars/delete': { body: z.looseObject({ avatar: z.string() }) },
    'POST /api/avatars/upload': {
        body: z.looseObject({ overwrite_name: z.string().optional() }),
        file: upload,
        query: crop,
    },
};
