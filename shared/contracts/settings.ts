import * as z from 'zod/mini';

// The HTTP endpoint accepts an arbitrary object. Validate the fields we edit
// without dropping fields owned by the other interface or by older versions.
const connection = {
    chat_completion_source: z.nullish(z.string()),
    custom_url: z.nullish(z.string()),
    custom_model: z.nullish(z.string()),
    reverse_proxy: z.nullish(z.string()),
    proxy_password: z.nullish(z.string()),
    sort_models: z.nullish(z.string()),
    group_models: z.nullish(z.boolean()),
    show_external_models: z.nullish(z.boolean()),
};

// Validate these together on edit or backup import. Unrecognized tag data must
// never prevent opening a chat or be discarded by an unrelated settings save.
const tag = z.looseObject({
    id: z.string().check(z.minLength(1)),
    name: z.string(),
    color: z.nullish(z.string()),
    color2: z.nullish(z.string()),
    sort_order: z.nullish(z.number()),
    folder_type: z.nullish(z.string()),
    filter_state: z.nullish(z.string()),
    is_hidden_on_character_card: z.nullish(z.boolean()),
});
export const tagDataSchema = z.object({
    tags: z.array(tag).check(z.refine((tags) => new Set(tags.map((item) => item.id)).size === tags.length)),
    tag_map: z.record(z.string(), z.array(z.string())),
});
export type TagData = z.output<typeof tagDataSchema>;

// Keep optional fields and third-party descriptor data when editing a persona.
const description = z.looseObject({
    description: z.nullish(z.string()),
    title: z.nullish(z.string()),
    lorebook: z.nullish(z.string()),
    position: z.nullish(z.number()),
    depth: z.nullish(z.number()),
    role: z.nullish(z.number()),
    connections: z.nullish(z.array(z.looseObject({ type: z.string(), id: z.union([z.string(), z.number()]) }))),
});
export const personaDataSchema = z.object({
    personas: z.record(z.string(), z.string()),
    persona_descriptions: z.record(z.string(), description),
    default_persona: z.nullish(z.string()),
});
export type PersonaData = z.output<typeof personaDataSchema>;

export const proxyPreset = z.looseObject({ name: z.string(), url: z.string(), password: z.nullish(z.string()) });
export type ProxyPreset = z.output<typeof proxyPreset>;

export const settingsSchema = z.looseObject({
    ...connection,
    main_api: z.nullish(z.string()),
    oai_settings: z.nullish(z.looseObject(connection)),
    power_user: z.nullish(z.looseObject({ auto_connect: z.nullish(z.boolean()) })),
});

export type Settings = z.output<typeof settingsSchema>;
