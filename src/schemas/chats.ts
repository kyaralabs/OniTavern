import { z } from 'zod';
import { upload } from './upload.ts';

const avatar_url = z.string();
const id = z.union([z.string(), z.number()]);
const flag = z.union([z.boolean(), z.number(), z.string()]).nullish();
const group = { body: z.looseObject({ id }) };
const character = { avatar_url, file_name: id };
const target = { is_group: flag, avatar_url: avatar_url.nullish() };
const hasTarget = (input: { is_group?: boolean | string | number | null; avatar_url?: string | null }) =>
    !!input.is_group || !!input.avatar_url;
const pinned = z.looseObject({ file_name: id, avatar: z.string().nullish(), group: id.nullish() });
// JSONL imports preserve legacy message fields and extension data verbatim.
// A row that the browser can open must also survive the next save.
const line = z.looseObject({});
const save = { chat: z.array(line), force: flag, base_revision: z.string().optional() };
const patch = {
    revision: z.hash('sha256'),
    count: z.int().nonnegative(),
    offset: z.int().nonnegative(),
    header: z.looseObject({ chat_metadata: z.looseObject({ integrity: z.string().min(1) }) }),
    messages: z.array(line),
};

export const chats = {
    'POST /api/chats/get': { body: z.looseObject({ ...character, file_name: id.nullish() }) },
    'POST /api/chats/save': { body: z.looseObject({ ...character, ...save }) },
    'POST /api/chats/patch': {
        body: z.union([z.strictObject({ ...character, ...patch }), z.strictObject({ id, ...patch })]),
    },
    'POST /api/chats/delete': { body: z.looseObject({ avatar_url, chatfile: z.string() }) },
    'POST /api/chats/rename': {
        body: z
            .looseObject({ ...target, original_file: z.string(), renamed_file: z.string() })
            .refine(hasTarget, { path: ['avatar_url'] }),
    },
    'POST /api/chats/export': {
        body: z
            .looseObject({
                ...target,
                file: z.string(),
                exportfilename: z.string().nullish(),
                format: z.string().nullish(),
            })
            .refine(hasTarget, {
                path: ['avatar_url'],
            }),
    },
    'POST /api/chats/import': {
        file: upload,
        body: z.looseObject({
            avatar_url,
            character_name: z.string(),
            user_name: z.string(),
            file_type: z.enum(['json', 'jsonl']),
        }),
    },
    'POST /api/chats/group/get': group,
    'POST /api/chats/group/info': group,
    'POST /api/chats/group/delete': group,
    'POST /api/chats/group/save': { body: z.looseObject({ id, ...save }) },
    'POST /api/chats/group/import': { file: upload },
    'POST /api/chats/search': {
        body: z
            .looseObject({ query: z.string().nullish(), avatar_url: avatar_url.nullish(), group_id: id.nullish() })
            .refine((input) => !!input.group_id || !!input.avatar_url, { path: ['avatar_url'] }),
    },
    'POST /api/chats/recent': {
        body: z.looseObject({
            max: z.union([z.number(), z.string().refine((value) => Number.isFinite(Number(value)))]).nullish(),
            pinned: z.array(pinned).nullish(),
            metadata: flag,
        }),
    },
};
