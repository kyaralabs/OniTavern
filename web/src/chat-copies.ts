import { chatRow } from '../../shared/contracts/responses.ts';
import { saveNewChat, searchChats, validTitle } from './chat-files.ts';
import { newIntegrity, fileLabel, type ChatRows } from './chat.ts';

type Snapshot = { header: ChatRows[number]; messages: ChatRows };

// Never restore a partial conversation. Older backups can start directly with a message.
export function readBackup(text: string): Snapshot {
    const messages: ChatRows = text
        .trim()
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line));
    const first = chatRow.parse(messages[0]);
    const header = 'mes' in first ? { user_name: 'unused', character_name: 'unused' } : messages.shift();
    if (
        !header ||
        !(typeof header.user_name === 'string' || typeof header.character_name === 'string' || header.chat_metadata) ||
        messages.some((row) => typeof row?.mes !== 'string')
    )
        throw new Error('Invalid chat backup');
    return { header, messages };
}

export async function saveCopy(
    avatar: string,
    { header, messages }: Snapshot,
    kind: 'Branch' | 'Checkpoint' | 'Restored',
    parent?: string,
    title?: string,
    group?: string,
) {
    let file = title?.trim();
    if (!file) {
        const used = new Set((await searchChats(avatar, '', undefined, group)).map((chat) => chat.file));
        const base = (parent || (group ? 'Group ' + group : fileLabel(avatar)))
            .replace(new RegExp(' - ' + kind + ' #\\d+$'), '')
            .replace(new RegExp('^' + kind + ' #\\d+ - '), '');
        const prefix = Array.from(base).slice(0, 55).join('') + ' - ' + kind + ' #';
        let index = 1;
        while (used.has(prefix + index)) index++;
        file = prefix + index;
    }
    if (!validTitle(file)) throw new Error('Use a shorter title without filename symbols such as / or ?.');
    // A backup can be restored under another character, where the parent name is unrelated.
    const metadata = { ...chatRow.parse(header).chat_metadata, integrity: newIntegrity(), main_chat: parent };
    const rows = [{ ...header, chat_metadata: metadata }, ...messages];
    if (group) {
        const { saveGroupCopy } = await import('./group-files.ts');
        await saveGroupCopy(group, file, rows, kind !== 'Checkpoint');
    } else await saveNewChat(avatar, file, rows);
    return file;
}
