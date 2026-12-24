import sanitize from 'sanitize-filename';
import { api } from './api.ts';
import { asBook, readBook, type LoreBook } from './lore-entries.ts';

export type OpenBook = { name: string; data: LoreBook };

export async function loadBook(name: string): Promise<OpenBook> {
    const data = await api('POST /api/worldinfo/get', { body: { name } });
    return { name, data: asBook(data) };
}

export async function saveBook(name: string, data: LoreBook) {
    await api('POST /api/worldinfo/edit', { body: { name, data } });
    return { name, data };
}

export function removeBook(name: string) {
    return api('POST /api/worldinfo/delete', { body: { name } });
}

// A missing file reads as an empty book. Check the names as well as the contents before
// replacing a file, and serialize changes from other preview tabs where Web Locks are available.
export async function updateBooks(current: OpenBook | undefined, change: (names: string[]) => Promise<void>) {
    async function update() {
        const { world_names: names } = await api('POST /api/settings/get', {});
        if (
            current &&
            (!names.includes(current.name) ||
                JSON.stringify((await loadBook(current.name)).data) !== JSON.stringify(current.data))
        ) {
            throw new Error('This book changed elsewhere. Reopen it before saving.');
        }
        await change(names);
    }
    return navigator.locks ? navigator.locks.request('lorebooks', update) : update();
}

export function checkName(names: string[], name: string) {
    if (!name || sanitize(name) !== name || sanitize(name + '.json') !== name + '.json')
        throw new Error('Choose a shorter file name without special characters.');
    if (names.some((item) => item.localeCompare(name, undefined, { sensitivity: 'base' }) === 0))
        throw new Error('A book already has that name or a similar one.');
}

export async function importFile(names: string[], file: File) {
    let name = file.name.replace(/\.[^.]+$/, '');
    if (names.includes(name)) {
        name = prompt('A book with this name exists. Import as', name + ' (1)')?.trim() ?? '';
        if (!name) return;
    }
    checkName(names, name);
    const { book, converted } = await readBook(file);
    const body = new FormData();
    body.set('avatar', file, name + '.json');
    if (converted) body.set('convertedData', JSON.stringify(book));
    const saved = await api('POST /api/worldinfo/import', { body });
    return { name: saved.name, data: book };
}
