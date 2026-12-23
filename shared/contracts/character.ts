import * as z from 'zod/mini';

// Fields a normalized card needs before the server adds the filename and file date.
export const cardDetails = z.looseObject({
    name: z.string(),
    chat: z.nullish(z.string()),
    description: z.string(),
    personality: z.string(),
    scenario: z.string(),
    first_mes: z.string(),
    mes_example: z.string(),
    tags: z.optional(z.array(z.string())),
    data: z.looseObject({
        system_prompt: z.optional(z.string()),
        post_history_instructions: z.optional(z.string()),
        extensions: z.optional(z.looseObject({})),
        tags: z.optional(z.array(z.string())),
    }),
});
