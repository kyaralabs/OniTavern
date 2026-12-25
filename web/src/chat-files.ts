import sanitize from 'sanitize-filename';
import { toast } from 'svelte-sonner';
import { getGroup, groupNames, listGroups } from './groups.ts';
import { api } from './api.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import { vectorsEnabled, vectorSettings } from './vector-settings.ts';
import { getCharacter, listCharacters, updateCharacter, type Character } from './characters.ts';
import { downloadFile } from './download.ts';
import { chatDate, fileLabel, type ChatRows, type Target } from './chat.ts';

export async function searchChats(avatar: string, query: string, signal?: AbortSignal, group?: string) {
    const body = group ? { group_id: (await getGroup(group, signal)).id, query } : { avatar_url: avatar, query };
    const rows = await api('POST /api/chats/search', { body, signal });
    return rows
        .map((row) => ({
            file: row.file_name,
            avatar: group ? undefined : avatar,
            group,
            date: chatDate(row.last_mes),
            preview: row.preview_message,
        }))
        .sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
}

export async function recentChats(max: number | undefined, signal: AbortSignal) {
    const rows = await api('POST /api/chats/recent', { body: { max }, signal });
    if (rows.some((row) => row.group != null)) await listGroups(signal).catch(() => signal.throwIfAborted());
    return rows.map((row) => ({
        file: row.file_id,
        avatar: row.avatar,
        group: row.group?.toString(),
        date: chatDate(row.last_mes),
        preview: row.mes,
    }));
}

export async function searchAllChats(query: string, signal: AbortSignal) {
    const [chats, cards] = await Promise.all([recentChats(undefined, signal), listCharacters(signal)]);
    const names = new Map(cards.map((card) => [card.avatar, card.name]));
    const words = query.toLowerCase().split(/\s+/);
    return chats.flatMap((chat) => {
        const name = chat.group ? groupNames.get(chat.group) : chat.avatar && names.get(chat.avatar);
        const content = [chat.file, name, fileLabel(chat.avatar, chat.group), chat.preview].join(' ').toLowerCase();
        return words.every((word) => content.includes(word)) ? [{ ...chat, name }] : [];
    });
}

// The chat file is already committed. A failed card update must never repeat the operation.
export async function rememberChat(character: Character | string, file?: string, previous?: string) {
    try {
        const card = typeof character === 'string' ? await getCharacter(character) : character;
        if (previous && card.chat !== previous) return;
        const chat = file ?? (await searchChats(card.avatar, ''))[0]?.file ?? '__@@UNSET@@__';
        await updateCharacter(card, { chat });
    } catch {
        toast.warning('Chat list updated, but the character’s last chat could not be updated.');
    }
}

export function validTitle(title: string) {
    // The server sanitizes and truncates the entire name, including the extension.
    const file = title + '.jsonl';
    return title.length > 0 && title !== '__@@UNSET@@__' && sanitize(file) === file;
}

// The server compares the revision and writes in the same turn. Never replace a colliding title.
export async function saveNewChat(avatar: string, file: string, chat: ChatRows) {
    try {
        await api('POST /api/chats/save', {
            body: { avatar_url: avatar, file_name: file, chat, base_revision: 'new' },
        });
    } catch (error) {
        if (error instanceof Error && error.cause === 409)
            throw new Error('That chat title is already in use.', { cause: error });
        throw new Error('Could not confirm the save. Check the chat list before trying again.', { cause: error });
    }
}

export async function exportChat({ file, avatar, group }: Target, format: 'jsonl' | 'txt') {
    const exportfilename = file + '.' + format;
    const { result } = await api('POST /api/chats/export', {
        body: { file: file + '.jsonl', avatar_url: avatar, is_group: !!group, exportfilename, format },
    });
    downloadFile(exportfilename, new Blob([result], { type: 'text/plain;charset=utf-8' }));
}

export async function removeChat({ avatar, group, file }: Target, settings: Settings | undefined) {
    if (group) {
        const { deleteGroupChat } = await import('./group-files.ts');
        await deleteGroupChat(group, file);
    } else if (avatar) {
        await api('POST /api/chats/delete', { body: { avatar_url: avatar, chatfile: file + '.jsonl' } });
        await rememberChat(avatar, undefined, file);
    }
    if (settings && vectorsEnabled(settings) && vectorSettings(settings).enabled_chats) {
        await api('POST /api/vector/purge', { body: { collectionId: file } }).catch(() =>
            toast.warning('Could not remove the chat vector index.'),
        );
    }
}

export async function renameChat({ avatar, group, file }: Target, title: string) {
    if (!validTitle(title)) throw new Error('Use a shorter title without filename symbols such as / or ?.');
    if (group) {
        const { renameGroupChat } = await import('./group-files.ts');
        await renameGroupChat(group, file, title);
        return { group, file: title };
    }
    if (!avatar) throw new Error('Choose a saved chat.');
    const { sanitizedFileName } = await api('POST /api/chats/rename', {
        body: { avatar_url: avatar, original_file: file + '.jsonl', renamed_file: title + '.jsonl' },
    });
    await rememberChat(avatar, sanitizedFileName, file);
    return { avatar, file: sanitizedFileName };
}
