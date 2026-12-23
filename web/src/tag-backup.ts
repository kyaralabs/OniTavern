import type { TagData } from '../../shared/contracts/settings.ts';
import { tagName } from './tags.ts';

export function mergeBackup(current: TagData, backup: TagData, overwrite: boolean): TagData {
    const tags = new Map(current.tags.map((tag) => [tag.id, tag]));
    const remap = new Map<string, string>();
    const claimed = new Set<string>();
    const originals = new Map<string, string | null>();
    for (const tag of current.tags) {
        const name = tagName(tag.name);
        originals.set(name, originals.has(name) ? null : tag.id);
    }
    const imported = new Set<string>();

    // Resolve against the original names so a rename cannot change the next match.
    // Lorebooks reference the local ID even when importing a replacement definition.
    for (const item of backup.tags) {
        const name = tagName(item.name);
        const byName = originals.get(name);
        const id = tags.has(item.id) ? item.id : (byName ?? item.id);
        const local = tags.get(id);
        if (!name || imported.has(name) || claimed.has(id) || (byName !== undefined && byName !== id)) {
            throw new Error(
                'Conflicting tag names or IDs for “' + item.name + '”. Rename the conflicting tags and try again.',
            );
        }
        claimed.add(id);
        imported.add(name);
        remap.set(item.id, id);
        if (!local) tags.set(id, item);
        else if (overwrite) {
            // The local filter lives on both the tag and the account.
            const settings = { ...item };
            delete settings.filter_state;
            tags.set(id, { ...local, ...settings, id });
        }
    }

    const assignments = new Map(Object.entries(current.tag_map));
    for (const [key, ids] of Object.entries(backup.tag_map)) {
        const merged = [...(assignments.get(key) ?? [])];
        for (const incoming of ids) {
            const id = remap.get(incoming) ?? incoming;
            if (!merged.includes(id)) merged.push(id);
        }
        if (merged.length) assignments.set(key, merged);
    }
    return { tags: [...tags.values()], tag_map: Object.fromEntries(assignments) };
}
