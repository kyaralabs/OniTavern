import { z } from 'zod';

// Multer has already streamed the upload to disk. Only inspect the metadata.
export const upload = z.looseObject({
    fieldname: z.literal('avatar'),
    originalname: z.string(),
    destination: z.string(),
    filename: z.string(),
    path: z.string(),
    size: z.number(),
});
export const crop = z.looseObject({
    // Invalid or repeated crop options have always meant no crop.
    crop: z.union([z.string(), z.array(z.unknown()), z.looseObject({})]).optional(),
});
