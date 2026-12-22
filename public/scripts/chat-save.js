import { getRequestHeaders } from '../script.js';
import { t } from './i18n.js';
import { compressRequest, sendChatWrite } from './request-compression.js';

const revisionHeader = 'X-Chat-Revision';

/** @typedef {{ avatar_url: string, file_name: string } | { id: string }} Target */
// Clearing the chat invalidates work even if the same file is immediately reopened.
export let chatOpenId = 0;

/** @type {{ key: string, revision?: string, rows?: string[], ready?: boolean }} */
let active;

export function clearChatRevision() {
    chatOpenId++;
    active = undefined;
}

export function markChatReady() {
    active.ready = true;
}

export function isChatReady() {
    return Boolean(active?.ready);
}

/** @param {Target} target */
export function renameChatRevision(target) {
    if (active) active.key = JSON.stringify(target);
}

/** @param {object[]} messages */
function snapshot(messages) {
    return messages.map((message) => JSON.stringify(message));
}

/** @param {Target} target */
export async function loadChatFile(target) {
    const session = { key: JSON.stringify(target) };
    active = session;
    const response = await fetch('id' in target ? '/api/chats/group/get' : '/api/chats/get', {
        method: 'POST',
        headers: { ...getRequestHeaders(), [revisionHeader]: '1' },
        body: JSON.stringify(target),
    });
    if (!response.ok) throw new Error('Chat could not be loaded');
    const data = await response.json();
    if (active !== session) throw new Error('Chat changed during load');
    // Keep the wire values before the caller migrates media or mutates any messages in place.
    active.revision = response.headers.get(revisionHeader);
    if (!active.revision || !Array.isArray(data)) throw new Error('Incomplete chat response');
    // Some imports have no header. Their first row is a real message.
    const fresh = !data.length;
    const header = !fresh && !Object.hasOwn(data[0], 'mes') ? data.shift() : null;
    active.rows = header?.chat_metadata ? snapshot(data) : [];
    return { messages: data, metadata: header?.chat_metadata ?? {}, fresh };
}

/**
 * Capture the requested save now, but compare it with the last acknowledged save only once
 * earlier writes have finished. A retry belongs to the same turn in the rename/delete queue.
 * @param {Target} target
 * @param {ChatHeader} header
 * @param {ChatMessage[]} messages
 * @param {boolean} force
 * @param {boolean} [copy] Only an explicit checkpoint or branch can save to a different file.
 */
export async function saveChatFile(target, header, messages, force, copy = false) {
    const session = active?.key === JSON.stringify(target) ? active : null;
    // A check inside the queue would be too late. Never enqueue an incomplete snapshot.
    if (!isChatReady() || (!session && !copy)) return null;
    const rows = snapshot(messages);
    const savedHeader = JSON.parse(JSON.stringify(header));
    const headers = { ...getRequestHeaders(), [revisionHeader]: '1' };
    const result = await sendChatWrite.run(async (signal) => {
        /** @param {string} url @param {object} data */
        async function post(url, data) {
            return fetch(url, await compressRequest({ method: 'POST', headers, body: JSON.stringify(data), signal }));
        }
        const revision = force ? undefined : session?.revision;
        const previous = session?.rows;
        let response;
        // A shorter chat deliberately removes messages. Only a full save may do that.
        if (
            revision &&
            previous?.length >= 32 &&
            rows.length >= previous.length &&
            savedHeader.chat_metadata?.integrity
        ) {
            let offset = 0;
            let end = rows.length;
            while (offset < previous.length && rows[offset] === previous[offset]) offset++;
            if (end === previous.length) {
                while (end > offset && rows[end - 1] === previous[end - 1]) end--;
            }
            const patch = {
                ...target,
                revision,
                count: previous.length,
                header: savedHeader,
                offset,
                messages: rows.slice(offset, end).map((row) => JSON.parse(row)),
            };
            response = await post('/api/chats/patch', patch).catch(() => null);
            if (response?.status === 409) return response;
            if (response?.status === 400) {
                const error = await response
                    .clone()
                    .json()
                    .catch(() => null);
                if (error?.error === 'integrity') return response;
            }
        }

        if (!response?.ok || !response.headers.get(revisionHeader)) {
            const chat = [savedHeader, ...rows.map((row) => JSON.parse(row))];
            response = await post('id' in target ? '/api/chats/group/save' : '/api/chats/save', {
                ...target,
                chat,
                force,
                base_revision: revision || undefined,
            });
        }
        if (response.ok && session) {
            session.revision = response.headers.get(revisionHeader) ?? revision;
            session.rows = rows;
        }
        return response;
    });
    if (result.status === 409) {
        toastr.error(
            t`This chat changed elsewhere. Copy your unsaved changes and reload the chat.`,
            t`Chat could not be saved`,
        );
        return null;
    }
    return result;
}
