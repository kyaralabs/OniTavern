import moment from 'moment';
import sanitize from 'sanitize-filename';
import { substituteParams } from '#shared/macros/macro-system.js';
import { regex_placement } from '#shared/regex.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { chatNote, noteSettings } from './authors-note.ts';
import { rememberChat, saveNewChat } from './chat-files.ts';
import { createdChat } from './quick-events.ts';
import { newIntegrity, type ChatRows } from './chat.ts';
import { beginMacros } from './chat-macros.ts';
import { loadSolo, string, type Fields, type Solo } from './solo.ts';
import { swipeIndex } from './swipes.ts';

function greetings({ card, regex }: Solo) {
    const alternate = Array.isArray(card.data.alternate_greetings) ? card.data.alternate_greetings : [];
    const swipes = [card.first_mes, ...alternate].map((text) =>
        regex.getRegexedString(text, regex_placement.AI_OUTPUT),
    );
    if (!swipes[0]) swipes.shift();
    return { swipes, hasAlternates: alternate.length > 0 };
}

export async function createChat(avatar: string, saved: Settings): Promise<string> {
    const metadata = { integrity: newIntegrity(), ...chatNote(noteSettings(saved)) };
    const solo = await loadSolo(avatar, saved, metadata);
    const { card } = solo;
    const now = moment();
    // Leave room for the timestamp and .jsonl even for four-byte characters.
    const prefix = sanitize(Array.from(card.name).slice(0, 55).join('')) || 'Chat';
    const file = prefix + ' - ' + now.format('YYYY-MM-DD@HH[h]mm[m]ss[s]SSS[ms]');
    const { checkMacros } = beginMacros(solo, [], file, 'greeting');
    const { swipes, hasAlternates } = greetings(solo);
    checkMacros();

    // Store the original macros. The reader expands the selected greeting in memory.
    const chat: ChatRows = [{ chat_metadata: metadata, user_name: 'unused', character_name: 'unused' }];
    if (swipes[0]) {
        const send_date = now.toISOString();
        const greeting = { name: card.name, is_user: false, is_system: false, send_date, mes: swipes[0], extra: {} };
        if (hasAlternates) {
            const swipe_info = swipes.map(() => ({ send_date, extra: {} }));
            Object.assign(greeting, { swipe_id: 0, swipes, swipe_info });
        }
        chat.push(greeting);
    }

    await saveNewChat(avatar, file, chat);
    await rememberChat(card, file);
    createdChat(metadata.integrity);
    return file;
}

export async function expandGreeting(
    avatar: string,
    saved: Settings,
    metadata: Fields,
    messages: ChatRows,
    greeting: string,
    file: string,
    signal?: AbortSignal,
    previousName?: string,
) {
    const next = structuredClone(metadata);
    const solo = await loadSolo(avatar, saved, next, signal);
    // Bind and expand synchronously. A late card load must not change another chat's macro inputs.
    signal?.throwIfAborted();
    const name2Override = string(messages[0].name) || solo.name2;
    if (previousName !== undefined) {
        const index = swipeIndex(messages[0]);
        const { swipes } = messages[0];
        const selected = Array.isArray(swipes) && string(swipes[index]);
        if (selected && /<user>|\{\{/i.test(selected)) greeting = selected;
        // A legacy swipe may already contain expanded names. Regex replacements
        // in other greetings can write chat variables, so compare on a copy.
        else if (previousName && !/\{\{/.test(greeting)) {
            beginMacros({ ...solo, metadata: structuredClone(next) }, messages, file, 'greeting');
            const template = greetings(solo).swipes[index];
            const previous = template?.replace(/\{\{(user|char)\}\}|<(user|char)>/gi, (token) =>
                /user/i.test(token) ? previousName : name2Override,
            );
            if (previous === greeting) greeting = template;
        }
    }
    const { checkMacros } = beginMacros(solo, messages, file, 'greeting');
    const text = substituteParams(greeting, { name2Override });
    checkMacros();
    Object.assign(metadata, next);
    return text;
}
