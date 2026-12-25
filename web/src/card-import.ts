import { api } from './api.ts';
import { cardNames, editedCards, getCharacter, type Character } from './characters.ts';
import { fields, string } from './fields.ts';

export const formats = ['png', 'json', 'yaml', 'yml', 'charx', 'byaf'];

// Use the same source hints as the current editor. A saved source is only fetched after confirmation.
export function cardSource(card?: Character) {
    const ext = card?.data.extensions;
    const chub = string(fields(ext?.chub).full_path);
    if (chub) return 'https://chub.ai/characters/' + chub;
    if (ext?.pygmalion_id) return 'https://pygmalion.chat/' + string(ext.pygmalion_id);
    if (ext?.github_repo) return 'https://github.com/' + string(ext.github_repo);
    if (ext?.source_url) return string(ext.source_url);
    const risu = fields(ext?.risuai).source;
    if (Array.isArray(risu) && string(risu[0]).startsWith('risurealm:'))
        return 'https://realm.risuai.net/character/' + risu[0].slice('risurealm:'.length);
    const slug = string(fields(ext?.perchance_data).slug);
    return slug ? 'https://perchance.org/ai-character-chat?data=' + slug : '';
}

async function fromLink(url: string, signal: AbortSignal) {
    const route = URL.canParse(url) ? 'POST /api/content/importurl' : 'POST /api/content/importuuid';
    const result = await api(route, { body: { url }, signal }).catch(() => {
        signal.throwIfAborted();
        throw new Error('Could not download the card. Check the link or ID and the hosts allowed by your server.');
    });
    if (result.type !== 'character')
        throw new Error('This is a lorebook. Download the file and choose Import in Lorebooks.');
    return result.file;
}

export async function importCard(source: File | string, username: string, signal: AbortSignal, replace?: Character) {
    const file = typeof source === 'string' ? await fromLink(source, signal) : source;
    const format = file.name.match(/\.([^.]+)$/)?.[1].toLowerCase();
    if (!format || !formats.includes(format)) throw new Error('Unsupported file type.');
    const form = new FormData();
    form.set('avatar', file);
    form.set('file_type', format);
    form.set('user_name', username);
    if (replace) {
        form.set('preserved_name', replace.avatar);
        form.set('if_unchanged', String(replace.date_added));
    } else form.set('require_readable', 'true');

    // Cancellation stops downloads and the rest of the queue. An upload must finish
    // so the result never suggests retrying a card that was already written.
    signal.throwIfAborted();
    const result = await api('POST /api/characters/import', { body: form }).catch((error: unknown) => {
        if (error instanceof Error && error.cause === 409)
            throw new Error('This card changed or was removed. Reopen it before replacing it.');
        if (error instanceof Error && error.cause === 413) throw new Error('The file exceeds the server upload limit.');
        if (error instanceof Error && error.cause === 400) throw new Error('The server could not read this card.');
        throw new Error('Could not confirm the import. Check Characters before trying again.');
    });
    if ('error' in result) throw new Error('The server could not import this card.');
    const avatar = result.file_name + '.png';
    cardNames.delete(avatar);
    editedCards.set(avatar, Date.now());
    // A detail read can fail after a successful import. Do not retry the write.
    const card = await getCharacter(avatar).catch(() => undefined);
    return { avatar, card };
}
