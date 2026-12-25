import sanitize from 'sanitize-filename';
import { api, fetchAttachment } from './api.ts';
import { dataUrl } from './attachments.ts';
import { backgroundTitle } from './backgrounds.ts';

export function askName(file: string, copy: boolean) {
    const stem = backgroundTitle(file);
    const name = prompt(copy ? 'Name for the global copy' : 'Rename background', stem)?.trim();
    if (!name || (!copy && name === stem)) return;
    const filename = name + file.slice(file.lastIndexOf('.'));
    if (sanitize(filename) !== filename) throw new Error('Choose a shorter name without special characters.');
    return filename;
}

export async function uploadGlobal(file: File) {
    const body = new FormData();
    body.set('avatar', file);
    try {
        return await api('POST /api/backgrounds/upload', { body, headers: { 'If-None-Match': '*' } });
    } catch (error) {
        if (error instanceof Error && error.cause === 412)
            throw new Error('A background named “' + file.name + '” already exists. Choose a different name.', {
                cause: error,
            });
        throw error;
    }
}

export async function copyGlobal(path: string, name: string) {
    const image = await fetchAttachment(path);
    return uploadGlobal(new File([await image.blob()], name));
}

export async function uploadChat(file: File, character: string) {
    const image = (await dataUrl(file)).split(',')[1];
    const format = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
    const response = await api('POST /api/images/upload', { body: { image, format, ch_name: character } });
    return response.path;
}
