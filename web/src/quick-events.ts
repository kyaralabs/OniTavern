import type { ChatSession } from './chat-session.svelte.ts';
import type { Connection } from './connection.svelte.ts';
import { activeSets, quickEnabled, type QuickReplyAction } from './quick-replies.ts';
import type { GenerationType } from './solo-prompt.ts';

export type QuickEvent =
    | 'executeOnStartup'
    | 'executeOnChatChange'
    | 'executeOnNewChat'
    | 'executeOnGroupMemberDraft'
    | 'executeBeforeGeneration'
    | 'executeOnUser'
    | 'executeOnAi'
    | string[]; // World Info automation IDs

export type QuickTask = QuickReplyAction | { events: QuickEvent[] } | { type: GenerationType; forced?: string };

export function triggered(connection: Connection, event: QuickEvent, chat?: ChatSession): QuickReplyAction[] {
    if (!connection.extensionsEnabled || !connection.settings || !quickEnabled(connection.settings)) return [];
    // Startup precedes the first chat change. Visibility only affects the bar.
    const current = event === 'executeOnStartup' ? undefined : chat;
    return activeSets(connection, current, current?.view?.target.avatar).flatMap(({ set }) =>
        set.qrList
            .filter((qr) => (Array.isArray(event) ? qr.automationId && event.includes(qr.automationId) : qr[event]))
            .map((reply) => ({ set, reply })),
    );
}

export function turnTriggers(connection: Connection, chat: ChatSession) {
    if (!connection.extensionsEnabled || !connection.settings || !quickEnabled(connection.settings)) return;
    let active = false;
    for (const { set } of activeSets(connection, chat, chat.view?.target.avatar)) {
        for (const reply of set.qrList) {
            if (reply.executeOnUser || reply.automationId) return { beforeUserPrompt: true };
            if (reply.executeOnAi || reply.executeBeforeGeneration || (chat.group && reply.executeOnGroupMemberDraft))
                active = true;
        }
    }
    if (active) return { beforeUserPrompt: false };
}

// A newly written chat is loaded through the same URL as an existing one.
// Never infer creation from a single greeting, or persist the flag in the file.
let created: string | undefined;
export function createdChat(integrity: string) {
    created = integrity;
}

export function openEvents(chat: ChatSession): QuickEvent[] {
    const fresh = !!created && chat.metadata?.integrity === created;
    if (fresh) created = undefined;
    const events: QuickEvent[] = [];
    if (fresh && chat.group) {
        for (const row of chat.messages) if (row.mes !== '...') events.push('executeOnAi');
    }
    events.push('executeOnChatChange');
    if (fresh) events.push('executeOnNewChat');
    if (!chat.group && chat.messages.length === 1 && chat.messages[0].mes !== '...') events.push('executeOnAi');
    return events;
}
