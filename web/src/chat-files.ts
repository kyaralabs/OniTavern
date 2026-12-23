import sanitize from 'sanitize-filename';
import { toast } from 'svelte-sonner';
import { api } from './api.ts';
import { getCharacter, updateCharacter, type Character } from './characters.ts';
import { chatDate, type ChatRows, type Target } from './chat.ts';

export async function searchChats(avatar: string, query: string, signal?: AbortSignal) {
    const rows = await api('POST /api/chats/search', { body: { avatar_url: avatar, query }, signal });
    return rows
        .map((row) => ({
            file: row.file_name,
            avatar,
            date: chatDate(row.last_mes),
            preview: row.preview_message,
        }))
        .sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
}

export async function recentChats(max: number, signal: AbortSignal) {
    const rows = await api('POST /api/chats/recent', { body: { max }, signal });
    return rows.map((row) => ({
        file: row.file_id,
        avatar: row.avatar,
        group: row.group?.toString(),
        date: chatDate(row.last_mes),
        preview: row.mes,
    }));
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
    const link = document.createElement('a');
    link.download = exportfilename;
    link.href = URL.createObjectURL(new Blob([result], { type: 'text/plain;charset=utf-8' }));
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 0);
}
