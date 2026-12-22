import { inputs } from './runtime.js';
import { MacroRegistry, MacroCategory, MacroValueType } from './MacroRegistry.js';

/**
 * Registers macros that inspect the current chat log and swipe state
 * (message texts, indices, swipes, and context boundaries).
 */
export function registerChatMacros() {
    const register = MacroRegistry.registerFrom('chat-macros.js');
    register('lastMessage', {
        category: MacroCategory.CHAT,
        description: 'Last message in the chat.',
        returns: 'Last message in the chat.',
        handler: () => String(getLastMessage() ?? ''),
    });

    register('lastMessageId', {
        category: MacroCategory.CHAT,
        description: 'Index of the last message in the chat.',
        returns: 'Index of the last message in the chat.',
        returnType: MacroValueType.INTEGER,
        handler: () => String(getLastMessageId() ?? ''),
    });

    register('lastUserMessage', {
        category: MacroCategory.CHAT,
        description: 'Last user message in the chat.',
        returns: 'Last user message in the chat.',
        handler: () => String(getLastUserMessage() ?? ''),
    });

    register('lastCharMessage', {
        category: MacroCategory.CHAT,
        description: 'Last character/bot message in the chat.',
        returns: 'Last character/bot message in the chat.',
        handler: () => String(getLastCharMessage() ?? ''),
    });

    register('firstIncludedMessageId', {
        category: MacroCategory.CHAT,
        description: 'Index of the first message included in the current context.',
        returns: 'Index of the first message included in the context.',
        returnType: MacroValueType.INTEGER,
        handler: () => String(getFirstIncludedMessageId() ?? ''),
    });

    register('firstDisplayedMessageId', {
        category: MacroCategory.CHAT,
        description: 'Index of the first displayed message in the chat.',
        returns: 'Index of the first displayed message in the chat.',
        returnType: MacroValueType.INTEGER,
        handler: () => String(getFirstDisplayedMessageId() ?? ''),
    });

    register('lastSwipeId', {
        category: MacroCategory.CHAT,
        description: '1-based index of the last swipe for the last message.',
        returns: '1-based index of the last swipe.',
        returnType: MacroValueType.INTEGER,
        handler: () => String(getLastSwipeId() ?? ''),
    });

    register('currentSwipeId', {
        category: MacroCategory.CHAT,
        description: '1-based index of the current swipe.',
        returns: '1-based index of the current swipe.',
        returnType: MacroValueType.INTEGER,
        handler: () => String(getCurrentSwipeId() ?? ''),
    });

    register('allChatRange', {
        category: MacroCategory.CHAT,
        description: 'Range of all message IDs in the chat (e.g. "0-10"). Empty string if the chat is empty.',
        returns: 'Range string from 0 to last message ID, or empty string.',
        handler: () => {
            const { chat } = inputs;
            if (!Array.isArray(chat) || chat.length === 0) {
                return '';
            }
            return `0-${chat.length - 1}`;
        },
    });
}

/** @param {{excludeSwipeInProgress?: boolean, filter?: ((message: import('./runtime.js').ChatMessage) => boolean) | null}} [options] */
export function getLastMessageId({ excludeSwipeInProgress = true, filter = null } = {}) {
    const { chat } = inputs;
    if (!Array.isArray(chat) || chat.length === 0) {
        return null;
    }

    for (let i = chat.length - 1; i >= 0; i--) {
        const message = chat[i];

        if (
            excludeSwipeInProgress &&
            message.swipes &&
            message.swipe_id !== undefined &&
            message.swipe_id >= message.swipes.length
        ) {
            continue;
        }

        if (!filter || filter(message)) {
            return i;
        }
    }

    return null;
}

function getLastMessage() {
    const mid = getLastMessageId();
    return typeof mid === 'number' ? (inputs.chat[mid]?.mes ?? '') : '';
}

function getLastUserMessage() {
    const mid = getLastMessageId({ filter: (m) => !!m.is_user && !m.is_system });
    return typeof mid === 'number' ? (inputs.chat[mid]?.mes ?? '') : '';
}

function getLastCharMessage() {
    const mid = getLastMessageId({ filter: (m) => !m.is_user && !m.is_system });
    return typeof mid === 'number' ? (inputs.chat[mid]?.mes ?? '') : '';
}

function getFirstIncludedMessageId() {
    const value = inputs.chatMetadata.lastInContextMessageId;
    return typeof value === 'number' ? value : null;
}

function getFirstDisplayedMessageId() {
    const mesId = Number(inputs.getFirstDisplayedMessageId());
    if (!Number.isNaN(mesId) && mesId >= 0) {
        return mesId;
    }
    return null;
}

function getLastSwipeId() {
    const mid = getLastMessageId({ excludeSwipeInProgress: false });
    if (typeof mid !== 'number') {
        return null;
    }
    const swipes = inputs.chat[mid]?.swipes;
    return Array.isArray(swipes) ? swipes.length : null;
}

function getCurrentSwipeId() {
    const mid = getLastMessageId({ excludeSwipeInProgress: false });
    if (typeof mid !== 'number') {
        return null;
    }
    const swipeId = inputs.chat[mid]?.swipe_id;
    return typeof swipeId === 'number' ? swipeId + 1 : null;
}
