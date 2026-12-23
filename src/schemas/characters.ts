import { z } from 'zod';
import { crop, upload } from './upload.ts';

const avatar_url = z.string();
const if_unchanged = z.string().optional();
const text = z.string().nullish();
const strings = z.union([z.string(), z.array(z.string())]).optional();
const form = {
    ch_name: z.string(),
    json_data: text,
    description: text,
    personality: text,
    scenario: text,
    first_mes: text,
    mes_example: text,
    creator_notes: text,
    system_prompt: text,
    post_history_instructions: text,
    creator: text,
    character_version: text,
    tags: strings,
    alternate_greetings: strings,
    talkativeness: z.union([z.number(), z.string()]).optional(),
    fav: z.union([z.boolean(), z.string()]).optional(),
    world: text,
    depth_prompt_prompt: text,
    depth_prompt_depth: z.union([z.string(), z.number()]).nullish(),
    depth_prompt_role: text,
    extensions: text,
};
// Send a patch for one avatar, or an array of avatars and a shared patch.
// Bulk mode wins even when both selectors are present. The patch can contain
// arbitrary extension fields and deletion markers.
const update = z
    .looseObject({
        avatar: z.string().optional(),
        avatars: z.array(z.string()).optional(),
        data: z.looseObject({}).optional(),
        filter: z.looseObject({ path: z.string().nullish() }).nullish(),
    })
    .superRefine((input, ctx) => {
        const required = input.avatars ? 'data' : 'avatar';
        if (input[required] === undefined)
            ctx.addIssue({
                code: 'invalid_type',
                expected: required === 'data' ? 'object' : 'string',
                path: [required],
            });
    });
const card = { body: z.looseObject({ avatar_url }) };

export const characters = {
    'POST /api/characters/all': { query: z.looseObject({ compact: z.string().optional() }) },
    'POST /api/characters/get': card,
    'POST /api/characters/duplicate': card,
    'POST /api/characters/create': {
        body: z.looseObject({ ...form, file_name: text, require_world: z.literal('true').optional() }),
        file: upload.optional(),
        query: crop,
    },
    'POST /api/characters/edit': {
        body: z.looseObject({ ...form, avatar_url, if_unchanged, chat: text, create_date: text }),
        file: upload.optional(),
        query: crop,
    },
    'POST /api/characters/edit-avatar': { ...card, file: upload, query: crop },
    'POST /api/characters/rename': { body: z.looseObject({ avatar_url, new_name: z.string() }) },
    'POST /api/characters/merge-attributes': { body: update },
    'POST /api/characters/delete': {
        body: z.looseObject({
            avatar_url,
            if_unchanged,
            delete_chats: z.union([z.boolean(), z.number(), z.string()]).nullish(),
        }),
    },
    'POST /api/characters/chats': {
        body: z.looseObject({
            avatar_url,
            simple: z.union([z.boolean(), z.number(), z.string()]).nullish(),
            metadata: z.union([z.boolean(), z.number(), z.string()]).nullish(),
        }),
    },
    'POST /api/characters/import': {
        file: upload,
        body: z.looseObject({
            file_type: z.enum(['png', 'json', 'yaml', 'yml', 'charx', 'byaf']),
            preserved_name: text,
            if_unchanged,
            require_readable: z.literal('true').optional(),
            user_name: text,
        }),
    },
    'POST /api/characters/export': { body: z.looseObject({ avatar_url, format: z.enum(['png', 'json']) }) },
};
