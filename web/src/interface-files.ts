import sanitize from 'sanitize-filename';
import { api } from './api.ts';
import { fields, type Fields } from './fields.ts';

type Named = Fields & { name: string };

// Themes and Quick Replies are replaced by filename. The server strips punctuation
// from that filename, but keeps it in the name inside the file.
export function changeInterfaceFile(
    folder: 'themes' | 'quick-replies',
    name: string,
    previous?: Named,
    next?: Named,
    parse: (value: unknown) => unknown = fields,
) {
    const file = sanitize(name + '.json');
    if (!name.trim() || !file.endsWith('.json') || file === '.json')
        throw new Error('Choose a shorter file name without special characters.');
    async function update() {
        const response = await api('POST /api/settings/get', {});
        const files = folder === 'themes' ? response.themes : response.quickReplyPresets;
        const noun = folder === 'themes' ? 'theme' : 'Quick Reply set';
        const matches = files.filter((value) => {
            const existing = sanitize(String(fields(value).name ?? '') + '.json');
            return previous ? existing === file : existing.toLowerCase() === file.toLowerCase();
        });
        const stale = 'This ' + noun + ' changed elsewhere. Reload before editing it.';
        const taken = 'A ' + noun + ' already has that name.';
        if (previous) {
            if (
                previous.name !== name ||
                matches.length !== 1 ||
                JSON.stringify(parse(matches[0])) !== JSON.stringify(previous)
            )
                throw new Error(stale);
        } else if (matches.length) throw new Error(taken);

        const headers = { [previous ? 'If-Match' : 'If-None-Match']: '*' };
        try {
            if (next) await api(`POST /api/${folder}/save`, { body: next, headers });
            else await api(`POST /api/${folder}/delete`, { body: { name }, headers });
        } catch (error) {
            if (error instanceof Error && error.cause === 412)
                throw new Error(previous ? stale : taken, { cause: error });
            throw error;
        }
    }
    return navigator.locks ? navigator.locks.request(folder, update) : update();
}

export function updatedList<T extends Named>(files: T[], name: string, next?: T) {
    const list = [...files];
    const index = list.findIndex((item) => item.name === name);
    if (next) {
        if (index >= 0) list[index] = next;
        else {
            const before = list.findIndex((item) => item.name.localeCompare(name) > 0);
            list.splice(before < 0 ? list.length : before, 0, next);
        }
    } else if (index >= 0) list.splice(index, 1);
    return list;
}
