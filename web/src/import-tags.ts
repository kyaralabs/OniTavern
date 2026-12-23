import type { Settings, TagData } from '../../shared/contracts/settings.ts';
import { createTag, libraryTags, tagName, type Tag } from './tags.ts';

// Saved values of tag_import_setting. Missing or unknown preferences ask before applying.
const ASK = 1,
    NONE = 2,
    ALL = 3,
    ONLY_EXISTING = 4;

export function tagImportMode(settings: Settings) {
    const power = settings.power_user;
    if (power?.import_card_tags !== undefined) return power.import_card_tags ? ASK : NONE;
    const mode = power?.tag_import_setting;
    return mode === ALL || mode === ONLY_EXISTING || mode === NONE ? mode : ASK;
}

export function importTags(settings: Settings, cards: { avatar: string; tags?: string[] }[]) {
    const mode = tagImportMode(settings);
    if (mode === NONE) return;
    const source = libraryTags(settings, cards);
    if (!source) throw new Error('Could not read your library tags. The imported cards are still saved.');
    const { data, account } = source;
    const existing = new Map<string, Tag>();
    const folders: string[] = [];
    for (const tag of data.tags) {
        const key = tagName(tag.name);
        if (!existing.has(key)) existing.set(key, tag);
        const state = account['CharacterList_tag_' + tag.id] ?? tag.filter_state;
        if (state === 'SELECTED' && tag.folder_type && tag.folder_type !== 'NONE') folders.push(tag.name);
    }

    // Ask once per name in a batch, but remember exactly which cards offered it.
    const pending = new Map<string, string>();
    const assignments = new Map<string, Set<string>>();
    for (const { avatar, tags = [] } of cards) {
        const assigned = data.tag_map[avatar] ?? [];
        const known: string[] = [];
        const fresh: string[] = [];
        for (const value of tags) {
            const name = value.trim();
            if (!name || name === 'ROOT' || name === 'TAVERN') continue;
            const tag = existing.get(tagName(name));
            if (tag && assigned.includes(tag.id)) continue;
            (tag ? known : fresh).push(name);
            if (known.length + fresh.length === 50) break;
        }
        const keys = assignments.get(avatar) ?? new Set<string>();
        if (mode !== ONLY_EXISTING) known.push(...fresh);
        for (const name of [...known, ...folders]) {
            const key = tagName(name);
            const tag = existing.get(key);
            if (tag && assigned.includes(tag.id)) continue;
            if (!pending.has(key)) pending.set(key, tag?.name ?? name);
            keys.add(key);
        }
        assignments.set(avatar, keys);
    }
    if (!pending.size) return;

    function apply(selected: string[]): TagData {
        const result = structuredClone(data);
        const keep = new Set(selected);
        let order = result.tags.reduce((max, tag) => Math.max(max, tag.sort_order ?? 0), 0);
        const ids = new Map<string, string>();
        for (const [key, name] of pending) {
            if (!keep.has(name)) continue;
            const tag = existing.get(key);
            const chosen = tag ?? createTag(name, ++order);
            if (!tag) result.tags.push(chosen);
            ids.set(key, chosen.id);
        }
        for (const [avatar, keys] of assignments) {
            for (const key of keys) {
                const id = ids.get(key);
                if (id) (result.tag_map[avatar] ??= []).push(id);
            }
        }
        return result;
    }

    return { ask: mode === ASK, choices: [...pending.values()], apply };
}
