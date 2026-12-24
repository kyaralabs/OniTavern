import sanitize from 'sanitize-filename';
import { api } from './api.ts';
import type { Character } from './characters.ts';
import { fields, string, type Fields } from './fields.ts';
import { asBook, entryDefaults } from './lore-entries.ts';

export function cardDraft(card?: Character) {
    const data = card?.data;
    const extensions = data?.extensions;
    const note = fields(extensions?.depth_prompt);
    const depth = Number(note.depth);
    const talk = Number(card?.talkativeness ?? 0.5);
    const greetings = data?.alternate_greetings;
    const role = note.role;
    return {
        ch_name: card?.name ?? '',
        description: card?.description ?? '',
        first_mes: card?.first_mes ?? '',
        alternate_greetings: Array.isArray(greetings)
            ? greetings.filter((item): item is string => typeof item === 'string')
            : [],
        personality: card?.personality ?? '',
        scenario: card?.scenario ?? '',
        mes_example: card?.mes_example ?? '',
        system_prompt: data?.system_prompt ?? '',
        post_history_instructions: data?.post_history_instructions ?? '',
        depth_prompt_prompt: string(note.prompt),
        depth_prompt_depth: Number.isInteger(depth) && depth >= 0 ? depth : 4,
        depth_prompt_role:
            role === 1 || role === 'user' ? 'user' : role === 2 || role === 'assistant' ? 'assistant' : 'system',
        talkativeness: Number.isFinite(talk) ? Math.min(1, Math.max(0, talk)) : 0.5,
        world: string(extensions?.world),
        creator: string(data?.creator),
        character_version: string(data?.character_version),
        creator_notes: string(data?.creator_notes ?? card?.creatorcomment),
        tags: data?.tags ?? card?.tags ?? [],
    };
}

export type CardDraft = ReturnType<typeof cardDraft>;

// Keep the full card book alongside the editable entries, as in convertCharacterBook.
// The lore editor uses the assigned IDs to mirror later changes back into originalData.
export function embeddedBook(raw: unknown) {
    const book = fields(raw);
    if (!Array.isArray(book.entries)) throw new Error('The embedded book has no entry list.');
    const entries: Record<string, Fields> = {};
    const originals = book.entries.map((row: unknown, index) => {
        const entry = fields(row);
        const uid = entry.id ?? index;
        if (typeof uid !== 'number' || entries[uid] || typeof entry.content !== 'string')
            throw new Error('The embedded book has invalid or duplicate entries.');
        const ext = fields(entry.extensions);
        // The card format uses snake_case for extension fields except these two.
        // Apply the card's top-level fields last, so they win over any custom extensions.
        const defaults = entryDefaults();
        for (const key of Object.keys(defaults)) {
            const name =
                key === 'useProbability' || key === 'selectiveLogic'
                    ? key
                    : key.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase());
            defaults[key] = ext[name] ?? defaults[key];
        }
        entries[uid] = {
            ...defaults,
            uid,
            key: entry.keys,
            keysecondary: entry.secondary_keys ?? [],
            characterFilter: entry.character_filter,
            comment: entry.comment ?? '',
            content: entry.content,
            constant: entry.constant ?? false,
            selective: entry.selective ?? false,
            order: entry.insertion_order,
            position: ext.position ?? (entry.position === 'before_char' ? 0 : 1),
            delayUntilRecursion: ext.delay_until_recursion ?? false,
            disable: !entry.enabled,
            addMemo: !!entry.comment,
            displayIndex: ext.display_index ?? index,
            extensions: ext,
        };
        return { ...entry, id: uid };
    });
    return asBook({ entries, originalData: { ...book, entries: originals } });
}

function withPortrait(body: object, image: File) {
    const form = new FormData();
    for (const [key, value] of Object.entries(body)) {
        if (Array.isArray(value)) {
            if (!value.length) form.append(key, '');
            for (const item of value) form.append(key + '[]', item);
        } else {
            form.append(key, String(value));
        }
    }
    form.append('avatar', image);
    return form;
}

export function validCardName(name: string) {
    // A chat folder is derived by stripping the first .png from the avatar.
    return !!name && !name.includes('.png') && sanitize(name) === name && sanitize(name + '.png') === name + '.png';
}

export async function saveCard(card: Character | undefined, base: CardDraft, draft: CardDraft, image?: File) {
    const { ch_name } = draft;
    const changes: Partial<CardDraft> = {};
    for (const key of Object.keys(draft) as (keyof CardDraft)[]) {
        const value = draft[key];
        if (key === 'ch_name' || JSON.stringify(base[key]) === JSON.stringify(value)) continue;
        Object.assign(changes, { [key]: value });
    }
    if (changes.tags) changes.tags = changes.tags.map((tag) => tag.trim()).filter(Boolean);
    if (changes.alternate_greetings) changes.alternate_greetings = changes.alternate_greetings.filter(Boolean);
    if (!card) {
        const body = { ...changes, ch_name, require_world: 'true' } as const;
        return api('POST /api/characters/create', { body: image ? withPortrait(body, image) : body });
    }
    const body = { ...changes, ch_name, avatar_url: card.avatar, if_unchanged: String(card.date_added) };
    await api('POST /api/characters/edit', { body: image ? withPortrait(body, image) : body });
    return card.avatar;
}
