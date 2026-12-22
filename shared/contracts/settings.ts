import * as z from 'zod/mini';

// The HTTP endpoint accepts an arbitrary object. Validate the fields we edit
// without dropping fields owned by the other interface or by older versions.
const connection = {
    chat_completion_source: z.nullish(z.string()),
    custom_url: z.nullish(z.string()),
    custom_model: z.nullish(z.string()),
};

export const settingsSchema = z.looseObject({
    ...connection,
    main_api: z.nullish(z.string()),
    oai_settings: z.nullish(z.looseObject(connection)),
    power_user: z.nullish(z.looseObject({ auto_connect: z.nullish(z.boolean()) })),
});

export type Settings = z.output<typeof settingsSchema>;
