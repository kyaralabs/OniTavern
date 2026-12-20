import { z } from 'zod';

const id = z.string();
const name = z.string();
const thumbnailFile = z.string();
const paths = z.array(z.string());
const assignment = z.looseObject({ id, paths });

export const imageMetadata = {
    'POST /api/image-metadata': {
        body: z
            .looseObject({ path: z.string().optional(), paths: paths.optional(), type: z.string().optional() })
            .refine((input) => input.path !== undefined || input.paths !== undefined, { path: ['path'] }),
    },
    'POST /api/image-metadata/all': { body: z.looseObject({ prefix: z.union([z.string(), z.number()]).nullish() }) },
    'POST /api/image-metadata/folders/create': { body: z.looseObject({ name }) },
    'POST /api/image-metadata/folders/update': {
        body: z.looseObject({ id, name: name.optional(), thumbnailFile: thumbnailFile.nullish() }),
    },
    'POST /api/image-metadata/folders/set-thumbnails': {
        body: z.looseObject({ updates: z.array(z.looseObject({ id, thumbnailFile })) }),
    },
    'POST /api/image-metadata/folders/delete': { body: z.looseObject({ id }) },
    'POST /api/image-metadata/folders/assign': { body: assignment },
    'POST /api/image-metadata/folders/unassign': { body: assignment },
};
