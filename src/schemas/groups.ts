import { z } from 'zod';

// Group and chat IDs occur as both timestamps and their string representation.
const id = z.union([z.string(), z.number()]);
const flag = z.union([z.boolean(), z.number(), z.string()]);
const number = z.union([z.number(), z.string().refine((value) => Number.isFinite(Number(value)))]);
const names = z.array(z.string()).nullish();
const group = {
    name: z.string().nullish(),
    members: names,
    avatar_url: z.string().nullish(),
    allow_self_responses: flag.nullish(),
    hideMutedSprites: flag.nullish(),
    activation_strategy: number.nullish(),
    generation_mode: number.nullish(),
    disabled_members: names,
    fav: flag.nullish(),
    chat_id: id.nullish(),
    chats: z.array(id).nullish(),
    auto_mode_delay: number.nullish(),
    generation_mode_join_prefix: z.string().nullish(),
    generation_mode_join_suffix: z.string().nullish(),
};
export const groups = {
    'POST /api/groups/all': {},
    'POST /api/groups/create': { body: z.looseObject(group) },
    'POST /api/groups/edit': { body: z.looseObject({ ...group, id }) },
    'POST /api/groups/delete': { body: z.looseObject({ id }) },
};
