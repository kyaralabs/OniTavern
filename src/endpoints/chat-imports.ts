import { tryParse } from '../util.ts';

type KoboldLite = {
    savedsettings: { chatname?: string; chatopponent?: string };
    actions: string[];
    prompt?: string;
};
type CaiHistory = { msgs: { src?: { is_human?: unknown }; text?: unknown }[] };
type RisuMessage = { role: string; name?: string; data?: string; time?: number | string };
type ChatExport =
    | KoboldLite
    | { histories: { histories?: CaiHistory[] } }
    | { data_visible: [string | null, string | null][] }
    | { messages: { userId?: string; msg: string }[] }
    | { type: 'risuChat'; data: { message: RisuMessage[] } };

const header = JSON.stringify({ chat_metadata: {}, user_name: 'unused', character_name: 'unused' });

function message(name: string, isUser: boolean, text: string, date = new Date()) {
    return { name, is_user: isUser, send_date: date.toISOString(), mes: text, extra: {} };
}

// Collect timestamps before serializing the messages, which can be large.
function serialize(messages: ReturnType<typeof message>[]) {
    return [header, ...messages.map((item) => JSON.stringify(item))].join('\n');
}

function importKoboldLiteChat(data: KoboldLite) {
    const inputToken = '{{[INPUT]}}';
    const outputToken = '{{[OUTPUT]}}';
    const userName = String(data.savedsettings.chatname);
    const characterName = String(data.savedsettings.chatopponent).split('||$||')[0];

    // Kobold Lite imports have historically written the message before its timestamp.
    function convert(msg: string) {
        const isUser = msg.includes(inputToken);
        return {
            name: isUser ? userName : characterName,
            is_user: isUser,
            mes: msg.replaceAll(inputToken, '').replaceAll(outputToken, '').trim(),
            send_date: new Date().toISOString(),
            extra: {},
        };
    }

    const messages = data.actions.map(convert);
    if (data.prompt) messages.unshift(convert(data.prompt));
    return serialize(messages);
}

/** One CAI Tools export can contain several histories. Check every history before saving any of them. */
function importCaiHistory(history: CaiHistory, userName: string, characterName: string) {
    const lines = [header];
    if (!Array.isArray(history.msgs)) throw new Error('Missing CAI Tools messages');
    for (const msg of history.msgs) {
        const isUser = msg.src?.is_human;
        if (typeof isUser !== 'boolean' || typeof msg.text !== 'string') {
            throw new Error('Invalid CAI Tools speaker or message');
        }
        lines.push(JSON.stringify(message(isUser ? userName : characterName, isUser, msg.text)));
    }
    return lines.join('\n');
}

/** Convert a JSON export to one or more JSONL chats. An unrecognized format returns undefined. */
export function importJsonChats(data: string, userName: string, characterName: string): string[] | undefined {
    const chat: ChatExport | null = JSON.parse(data);
    if (chat === null || typeof chat !== 'object') return undefined;
    if ('savedsettings' in chat) return [importKoboldLiteChat(chat)];
    if ('histories' in chat) {
        return (chat.histories.histories ?? []).map((history) => importCaiHistory(history, userName, characterName));
    }

    const messages: ReturnType<typeof message>[] = [];
    if ('data_visible' in chat && Array.isArray(chat.data_visible)) {
        // Oobabooga stores pairs of user and character messages, either of which can be empty.
        for (const pair of chat.data_visible) {
            if (pair[0]) messages.push(message(userName, true, pair[0]));
            if (pair[1]) messages.push(message(characterName, false, pair[1]));
        }
    } else if ('messages' in chat && Array.isArray(chat.messages)) {
        // Agnai
        for (const { userId, msg } of chat.messages) {
            messages.push(message(userId ? userName : characterName, !!userId, msg));
        }
    } else if ('type' in chat && chat.type === 'risuChat') {
        for (const item of chat.data.message) {
            const isUser = item.role === 'user';
            const name = item.name ?? (isUser ? userName : characterName);
            messages.push(message(name, isUser, item.data ?? '', new Date(Number(item.time ?? Date.now()))));
        }
    } else {
        return undefined;
    }
    return [serialize(messages)];
}

type ChubText = string | { message?: string };

/** Flatten Chub messages and swipes while retaining the other fields of each JSONL record. */
export function flattenChubChat(lines: string[]) {
    function convert(line: string) {
        const row = tryParse<{ mes?: ChubText; swipes?: ChubText[] }>(line);
        if (!row) return line;

        if (row.mes && typeof row.mes === 'object' && row.mes.message) {
            row.mes = row.mes.message;
        }
        if (Array.isArray(row.swipes)) {
            row.swipes = row.swipes.map((swipe) => (typeof swipe === 'string' ? swipe : swipe.message || swipe));
        }
        return JSON.stringify(row);
    }

    return lines.map(convert).join('\n');
}
