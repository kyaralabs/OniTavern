import { z } from 'zod';
import { upload } from './upload.ts';

export const backgrounds = {
    'POST /api/backgrounds/all': {},
    'POST /api/backgrounds/folders': {},
    'POST /api/backgrounds/delete': { body: z.looseObject({ bg: z.string() }) },
    'POST /api/backgrounds/rename': { body: z.looseObject({ old_bg: z.string(), new_bg: z.string() }) },
    'POST /api/backgrounds/upload': { file: upload },
};
