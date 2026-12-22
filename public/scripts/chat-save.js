import { createChatWriter } from '#shared/chat-save.js';
import { compressRequest } from '#shared/request-compression.js';
import { getRequestHeaders } from '../script.js';
import { t } from './i18n.js';

/** @param {string} url @param {RequestInit} request */
async function send(url, request) {
    const compress = url.endsWith('/save') || url === '/api/chats/patch';
    return fetch(url, compress ? await compressRequest(request) : request);
}

const writer = createChatWriter({
    getHeaders: getRequestHeaders,
    post(url, data, options) {
        return send(url, { method: 'POST', body: JSON.stringify(data), ...options });
    },
    onConflict() {
        toastr.error(
            t`This chat changed elsewhere. Copy your unsaved changes and reload the chat.`,
            t`Chat could not be saved`,
        );
    },
});

export const { isChatReady, markChatReady, renameChatRevision, loadChatFile, saveChatFile } = writer;

// Clearing the chat invalidates work even if the same file is immediately reopened.
export let chatOpenId = 0;
export function clearChatRevision() {
    chatOpenId++;
    writer.clearChatRevision();
}

/** @param {string} url @param {RequestInit} request */
export function sendChatWrite(url, request) {
    return writer.writes.run((signal) => send(url, { ...request, signal }));
}
sendChatWrite.idle = writer.writes.idle;
