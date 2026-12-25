import moment from 'moment';
import { toast } from 'svelte-sonner';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api, postChat } from './api.ts';
import { chatNote, noteSettings } from './authors-note.ts';
import { readBackup } from './chat-copies.ts';
import { validTitle } from './chat-files.ts';
import { createdChat } from './quick-events.ts';
import { newIntegrity, type ChatRows } from './chat.ts';
import { getGroup, listGroups, saveGroup, type Group } from './groups.ts';

function listed(group: Group, file: string) {
    return group.chats?.find((id) => String(id) === file);
}

function timestamp(group: Group) {
    let time = Date.now();
    let file: string;
    do {
        file = moment(time++).format('YYYY-MM-DD@HH[h]mm[m]ss[s]SSS[ms]');
    } while (listed(group, file) != null || String(group.chat_id) === file);
    return file;
}

// Empty files and missing files both return []. Only a missing file has revision "new".
export async function missingGroupChat(file: string) {
    const response = await postChat('/api/chats/group/get', { id: file }, { headers: { 'X-Chat-Revision': '1' } });
    await response.body?.cancel();
    if (!response.ok) throw new Error('Could not check the group chat.');
    return response.headers.get('X-Chat-Revision') === 'new';
}

export async function rememberGroupChat(group: Group, file: string) {
    const chat_id = listed(group, file);
    if (chat_id == null || String(group.chat_id) === file) return;
    try {
        await saveGroup({ ...group, chat_id }, group);
    } catch {
        toast.warning('Could not update the group’s last chat.');
    }
}

// The chat and group are separate files. Never undo a confirmed file operation
// when a lost reply could mean the group update already succeeded.
async function updateList(group: Group, chats: (string | number)[], chat_id: Group['chat_id'], change: string) {
    try {
        await saveGroup({ ...group, chats, chat_id }, group);
    } catch (error) {
        toast.warning(change + ' Check the group’s chat list before trying again.');
        throw error;
    }
}

async function addChat(group: Group, file: string, activate: boolean) {
    const existing = listed(group, file);
    if (existing != null) {
        if (activate) await rememberGroupChat(group, file);
        return;
    }
    await updateList(group, [...(group.chats ?? []), file], activate ? file : group.chat_id, 'Saved ' + file + '.');
}

async function saveNew(group: Group, file: string, chat: ChatRows, activate: boolean) {
    if (!validTitle(file)) throw new Error('Invalid group chat title.');
    try {
        await api('POST /api/chats/group/save', { body: { id: file, chat, base_revision: 'new' } });
    } catch (error) {
        if (error instanceof Error && error.cause === 409)
            throw new Error('That group chat title is already in use.', { cause: error });
        throw new Error('Could not confirm the save. Check the chat list before trying again.', { cause: error });
    }
    await addChat(group, file, activate);
}

export async function saveGroupCopy(id: string, file: string, chat: ChatRows, activate: boolean) {
    await saveNew(await getGroup(id), file, chat, activate);
}

export async function newGroupChat(id: string, settings: Settings) {
    const [{ groupContext, speakerFields }, { loadSolo }, { beginMacros }, { substituteParams }] = await Promise.all([
        import('./group-turn.ts'),
        import('./solo.ts'),
        import('./chat-macros.ts'),
        import('#shared/macros/macro-system.js'),
    ]);
    const context = await groupContext(id);
    const { group, members } = context;
    const first = String(group.chat_id);
    const placeholder = !group.chat_size && group.chats?.length === 1 && String(group.chats[0]) === first;
    const file = placeholder && (await missingGroupChat(first)) ? first : timestamp(group);
    const metadata = { integrity: newIntegrity(), ...chatNote(noteSettings(settings)) };
    const messages: ChatRows = [];
    // Each member sees the greetings and chat variables established by earlier members.
    for (const card of members) {
        const alternatives = Array.isArray(card.data.alternate_greetings) ? card.data.alternate_greetings : [];
        const choices = [card.first_mes, ...alternatives].filter(
            (text): text is string => typeof text === 'string' && !!text,
        );
        if (!choices.length) continue;
        const greeting = choices[Math.floor(Math.random() * choices.length)];
        const solo = await loadSolo(card.avatar, settings, metadata, undefined, context);
        const { checkMacros } = beginMacros(solo, messages, file, 'greeting');
        const mes = substituteParams(greeting.trim(), { name2Override: card.name });
        checkMacros();
        if (!mes) continue;
        messages.push({
            name: card.name,
            is_user: false,
            is_system: false,
            send_date: new Date().toISOString(),
            ...speakerFields(card),
            extra: { gen_id: Date.now() * Math.random() * 1_000_000 },
            mes,
        });
    }
    const header = { chat_metadata: metadata, user_name: 'unused', character_name: 'unused' };
    await saveNew(group, file, [header, ...messages], true);
    createdChat(metadata.integrity);
    return file;
}

export async function importGroupChat(id: string, file: File) {
    // Validate the entire JSONL, including headerless histories. Upload the original bytes.
    readBackup(await file.text());
    const group = await getGroup(id);
    const body = new FormData();
    body.append('avatar', file);
    const result = await api('POST /api/chats/group/import', { body });
    if ('error' in result) throw new Error('Could not import that group chat.');
    await addChat(group, result.res, false);
    return result.res;
}

// Every group uses the same folder. A stale selection or shared ID must not
// rename or delete another group's history.
async function editableGroup(id: string, file: string) {
    const groups = await listGroups();
    const group = groups.find((item) => String(item.id) === id);
    if (!group || !validTitle(file) || listed(group, file) == null)
        throw new Error('This chat is no longer available in the group.');
    if (groups.some((other) => other !== group && listed(other, file) != null))
        throw new Error('Another group uses this chat.');
    return group;
}

export async function renameGroupChat(id: string, file: string, title: string) {
    const group = await editableGroup(id, file);
    if (!validTitle(title) || listed(group, title) != null) throw new Error('Choose a different group chat title.');
    const { sanitizedFileName } = await api('POST /api/chats/rename', {
        body: { is_group: true, original_file: file + '.jsonl', renamed_file: title + '.jsonl' },
    });
    const chats = (group.chats ?? []).filter((item) => String(item) !== file);
    chats.push(sanitizedFileName);
    const current = String(group.chat_id) === file ? sanitizedFileName : group.chat_id;
    await updateList(group, chats, current, 'Renamed the chat to ' + sanitizedFileName + '.');
}

export async function deleteGroupChat(id: string, file: string) {
    const group = await editableGroup(id, file);
    await api('POST /api/chats/group/delete', { body: { id: file } });
    const chats = (group.chats ?? []).filter((item) => String(item) !== file);
    if (!chats.length) chats.push(timestamp(group));
    const current = String(group.chat_id) === file ? chats.at(-1) : group.chat_id;
    await updateList(group, chats, current, 'Deleted ' + file + '.');
}
