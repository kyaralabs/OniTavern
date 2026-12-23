import { createWriteQueue } from './request-compression.js';

const revisionHeader = 'X-Chat-Revision';

/** @typedef {{ avatar_url: string, file_name: string } | { id: string }} Target */
/** @typedef {{ headers: Record<string, string>, signal?: AbortSignal }} Options */

/** @param {Target} left @param {Target} right */
function sameChat(left, right) {
    if ('id' in left) return 'id' in right && left.id === right.id;
    return 'avatar_url' in right && left.avatar_url === right.avatar_url && left.file_name === right.file_name;
}

/** @param {object[]} messages */
function snapshot(messages) {
    return messages.map((message) => JSON.stringify(message));
}

/**
 * One open chat and one write queue per interface. Keep the queue across chat
 * switches so a rename or delete cannot overtake a pending save or its retry.
 * @param {{
 *     getHeaders: () => Record<string, string>,
 *     post: (path: string, body: object, options: Options) => Promise<Response>,
 *     readChat?: (response: Response) => Promise<unknown>,
 *     onConflict: () => void,
 * }} transport
 */
export function createChatWriter({ getHeaders, post, readChat = (response) => response.json(), onConflict }) {
    const writes = createWriteQueue(60_000);
    const headers = () => ({ ...getHeaders(), [revisionHeader]: '1' });
    /** @type {{ target: Target, revision?: string, rows?: string[], ready?: boolean } | undefined} */
    let active;

    function clearChatRevision() {
        active = undefined;
    }

    function markChatReady() {
        if (!active?.revision) throw new Error('Incomplete chat response');
        active.ready = true;
    }

    function isChatReady() {
        return Boolean(active?.ready);
    }

    /** @param {Target} target */
    function renameChatRevision(target) {
        if (active) active.target = { ...target };
    }

    /** @param {Target} target */
    async function loadChatFile(target) {
        const session = { target: { ...target } };
        active = session;
        const path = 'id' in target ? '/api/chats/group/get' : '/api/chats/get';
        const response = await post(path, session.target, { headers: headers() });
        if (!response.ok) throw new Error('Chat could not be loaded');
        const data = await readChat(response);
        if (active !== session) throw new Error('Chat changed during load');
        // Keep the wire values before the caller migrates media or mutates any messages in place.
        const revision = response.headers.get(revisionHeader);
        if (!revision || !Array.isArray(data)) throw new Error('Incomplete chat response');
        // Some imports have no header. Their first row is a real message.
        const fresh = !data.length;
        const header = !fresh && !Object.hasOwn(data[0], 'mes') ? data.shift() : null;
        active.revision = revision;
        active.rows = header?.chat_metadata ? snapshot(data) : [];
        return { messages: data, header, metadata: header?.chat_metadata ?? {}, fresh };
    }

    /**
     * Capture the requested save now, but compare it with the last acknowledged save only once
     * earlier writes have finished. A retry belongs to the same turn in the rename/delete queue.
     * @param {Target} target
     * @param {{ chat_metadata: { integrity?: string } } | null} header Pass null to preserve a headerless import.
     * @param {object[]} messages
     * @param {boolean} force
     * @param {boolean} [copy] Only an explicit checkpoint or branch can save to a different file.
     */
    async function saveChatFile(target, header, messages, force, copy = false) {
        const session = active && sameChat(active.target, target) ? active : null;
        // A check inside the queue would be too late. Never enqueue an incomplete snapshot.
        if (!isChatReady() || (!session && !copy)) return null;
        const destination = { ...target };
        const rows = snapshot(messages);
        const savedHeader = JSON.parse(JSON.stringify(header));
        const requestHeaders = headers();
        const result = await writes.run(async (signal) => {
            const options = { headers: requestHeaders, signal };
            const revision = force ? undefined : session?.revision;
            const previous = session?.rows ?? [];
            let response;
            // A shorter chat deliberately removes messages. Only a full save may do that.
            if (
                revision &&
                previous.length >= 32 &&
                rows.length >= previous.length &&
                savedHeader?.chat_metadata?.integrity
            ) {
                let offset = 0;
                let end = rows.length;
                while (offset < previous.length && rows[offset] === previous[offset]) offset++;
                if (end === previous.length) {
                    while (end > offset && rows[end - 1] === previous[end - 1]) end--;
                }
                const patch = {
                    ...destination,
                    revision,
                    count: previous.length,
                    header: savedHeader,
                    offset,
                    messages: rows.slice(offset, end).map((row) => JSON.parse(row)),
                };
                response = await post('/api/chats/patch', patch, options).catch(() => null);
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
                const chat = rows.map((row) => JSON.parse(row));
                if (savedHeader) chat.unshift(savedHeader);
                const path = 'id' in destination ? '/api/chats/group/save' : '/api/chats/save';
                response = await post(path, { ...destination, chat, force, base_revision: revision }, options);
            }
            if (response.ok && session) {
                session.revision = response.headers.get(revisionHeader) ?? revision;
                // A patch assumes the first line on disk is a header.
                session.rows = savedHeader?.chat_metadata ? rows : [];
            }
            return response;
        });
        if (result.status === 409) {
            onConflict();
            return null;
        }
        return result;
    }

    return { writes, clearChatRevision, markChatReady, isChatReady, renameChatRevision, loadChatFile, saveChatFile };
}
