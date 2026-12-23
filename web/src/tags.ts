import { tagDataSchema, type Settings, type TagData } from '../../shared/contracts/settings.ts';
import { newIntegrity as newId } from './chat.ts';

export type Tag = TagData['tags'][number];
export type TagView = 'filter' | 'manage' | { avatar: string; name: string };
const names = new Intl.Collator('en', { sensitivity: 'base' });
// Match existing tag names the same way as the current interface.
export function tagName(name: string) {
    return name
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
}

export function createTag(name: string, sort_order: number): Tag {
    return {
        id: newId(),
        name,
        sort_order,
        create_date: Date.now(),
        color: '',
        color2: '',
        filter_state: 'UNDEFINED',
        folder_type: 'NONE',
        is_hidden_on_character_card: false,
    };
}

export function usageCounts(data: TagData) {
    const counts = new Map<string, number>();
    for (const ids of Object.values(data.tag_map)) {
        for (const id of new Set(ids)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
}

export function ordered(tags: Tag[], mode: string, counts: Map<string, number>) {
    return [...tags].sort((a, b) => {
        if (mode === 'by_entries') {
            const diff = (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0);
            if (diff) return diff;
        } else if (mode !== 'alphabetical') {
            const diff = (a.sort_order ?? Infinity) - (b.sort_order ?? Infinity);
            if (diff) return diff;
        }
        return names.compare(a.name, b.name);
    });
}

const filterKey = (id: string) => 'CharacterList_tag_' + id;
export function libraryTags(settings: Settings, cards: { avatar: string }[]) {
    const parsed = tagDataSchema.safeParse({
        tags:
            settings.tags === undefined
                ? ['Plain Text', 'OpenAI', 'W++', 'Boostyle', 'PList', 'AliChat'].map(createTag)
                : settings.tags,
        tag_map: settings.tag_map ?? {},
    });
    const storage = settings.accountStorage;
    if (!parsed.success || (storage != null && (typeof storage !== 'object' || Array.isArray(storage)))) return;
    const account = (storage ?? {}) as Record<string, unknown>;
    const data = parsed.data;
    const counts = usageCounts(data);
    const mode = settings.power_user?.tag_sort_mode;
    const sort = typeof mode === 'string' ? mode : settings.power_user?.auto_sort_tags ? 'alphabetical' : 'manual';
    const folders = !!settings.power_user?.bogus_folders;
    const tags = ordered(data.tags, sort, counts);
    // The shared filter can include a tag used only by groups. Leave it saved
    // but don't apply it to a library that can only show characters.
    const assigned = new Set(cards.flatMap(({ avatar }) => data.tag_map[avatar] ?? []));
    const available = tags.filter((tag) => assigned.has(tag.id));
    const filters: Record<string, number> = Object.fromEntries(
        available.map((tag) => {
            const state = account[filterKey(tag.id)] ?? tag.filter_state;
            return [tag.id, state === 'SELECTED' ? 1 : state === 'EXCLUDED' ? -1 : 0];
        }),
    );
    const active = available.filter((tag) => filters[tag.id]);
    const closed = folders ? available.filter((tag) => tag.folder_type === 'CLOSED' && filters[tag.id] !== 1) : [];
    const byId = new Map(tags.map((tag, index) => [tag.id, { tag, index }]));
    function matches(avatar: string) {
        const ids = data.tag_map[avatar] ?? [];
        return (
            active.every(({ id }) => ids.includes(id) === (filters[id] === 1)) &&
            !closed.some(({ id }) => ids.includes(id))
        );
    }
    function badges(avatar: string) {
        return (data.tag_map[avatar] ?? [])
            .flatMap((id) => byId.get(id) ?? [])
            .filter(({ tag }) => !tag.is_hidden_on_character_card)
            .sort((a, b) => a.index - b.index);
    }
    return { settings, account, data, folders, sort, filters, active, closed, matches, badges };
}
export type LibraryTags = NonNullable<ReturnType<typeof libraryTags>>;

export function removeTag(data: TagData, id: string, merge?: string) {
    data.tags = data.tags.filter((tag) => tag.id !== id);
    // Character avatars and group IDs share one map. Never assume every key is a loaded card.
    for (const [key, ids] of Object.entries(data.tag_map)) {
        if (!ids.includes(id)) continue;
        const remaining = ids.filter((entry) => entry !== id);
        if (merge && !remaining.includes(merge)) remaining.push(merge);
        data.tag_map[key] = remaining;
    }
}

export function tagChanges(source: LibraryTags, data: TagData, filters: Record<string, number>) {
    const account = { ...source.account };
    const counts = usageCounts(data);
    const kept = new Set(data.tags.map((tag) => tag.id));
    for (const { id } of source.data.tags) {
        if (kept.has(id)) continue;
        for (const context of ['CharacterList', 'GroupCandidates', 'GroupMembers'])
            delete account[context + '_tag_' + id];
    }
    // Prepare both storage formats without changing the editable draft. A failed
    // save can be retried after the user has cleared the selection again.
    const tags = data.tags.map((tag) => {
        const id = tag.id;
        const state = counts.has(id) ? filters[id] : 0;
        if (!Object.hasOwn(source.filters, id) || source.filters[id] === state) return tag;
        const filter_state = state === 1 ? 'SELECTED' : state === -1 ? 'EXCLUDED' : 'UNDEFINED';
        account[filterKey(id)] = filter_state;
        return { ...tag, filter_state };
    });
    const accountStorage = Object.keys(account).length || source.settings.accountStorage ? account : undefined;
    return { tags, tag_map: data.tag_map, accountStorage };
}
