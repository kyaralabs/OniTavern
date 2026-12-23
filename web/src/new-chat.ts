import moment from 'moment';
import sanitize from 'sanitize-filename';
import { substituteParams } from '#shared/macros/macro-system.js';
import { regex_placement } from '#shared/regex.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import { rememberChat } from './chat-files.ts';
import type { ChatRows } from './chat.ts';
import { beginMacros } from './chat-macros.ts';
import { loadSolo, string, type Fields } from './solo.ts';

export async function createChat(avatar: string, saved: Settings): Promise<string> {
    // randomUUID is unavailable on phones connected over plain HTTP.
    const integrity = crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-');
    const metadata = { integrity };
    const solo = await loadSolo(avatar, saved, metadata);
    const { card, regex } = solo;
    const now = moment();
    // Leave room for the timestamp and .jsonl even for four-byte characters.
    const prefix = sanitize(Array.from(card.name).slice(0, 55).join('')) || 'Chat';
    const file = prefix + ' - ' + now.format('YYYY-MM-DD@HH[h]mm[m]ss[s]SSS[ms]');
    const { checkMacros } = beginMacros(solo, [], file, 'greeting');
    const alternate = Array.isArray(card.data.alternate_greetings) ? card.data.alternate_greetings : [];
    const swipes = [card.first_mes, ...alternate].map((text) =>
        regex.getRegexedString(text, regex_placement.AI_OUTPUT),
    );
    checkMacros();
    if (!swipes[0]) swipes.shift();

    // Store the original macros. The reader expands the selected greeting in memory.
    const chat: ChatRows = [{ chat_metadata: metadata, user_name: 'unused', character_name: 'unused' }];
    if (swipes[0]) {
        const send_date = now.toISOString();
        const greeting = { name: card.name, is_user: false, is_system: false, send_date, mes: swipes[0], extra: {} };
        if (alternate.length) {
            const swipe_info = swipes.map(() => ({ send_date, extra: {} }));
            Object.assign(greeting, { swipe_id: 0, swipes, swipe_info });
        }
        chat.push(greeting);
    }

    // The server compares the revision and writes in the same turn. Never replace a colliding title.
    await api('POST /api/chats/save', { body: { avatar_url: avatar, file_name: file, chat, base_revision: 'new' } });
    await rememberChat(card, file);
    return file;
}

export async function expandGreeting(
    avatar: string,
    saved: Settings,
    metadata: Fields,
    messages: ChatRows,
    greeting: string,
    file: string,
    signal: AbortSignal,
) {
    const next = structuredClone(metadata);
    const solo = await loadSolo(avatar, saved, next, signal);
    // Bind and expand synchronously. A late card load must not change another chat's macro inputs.
    signal.throwIfAborted();
    const { checkMacros } = beginMacros(solo, messages, file, 'greeting');
    const text = substituteParams(greeting, { name2Override: string(messages[0].name) || solo.name2 });
    checkMacros();
    Object.assign(metadata, next);
    return text;
}
