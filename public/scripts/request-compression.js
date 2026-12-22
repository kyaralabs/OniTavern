/**
 * @type {RequestCompressionConfig}
 *
 * @typedef {Object} RequestCompressionConfig
 * @property {boolean} enabled Whether request compression is enabled.
 * @property {number} minPayloadSize Minimum payload size in bytes to trigger compression.
 * @property {number} maxPayloadSize Hard upper payload size limit for compression.
 * @property {number} timeout Timeout for request compression in milliseconds.
 */
const requestCompressionConfig = {
    enabled: false,
    minPayloadSize: 0,
    maxPayloadSize: 0,
    timeout: 0,
};

/**
 * Sets the configuration for request compression from the server.
 * @param {RequestCompressionConfig} config Configuration object for request compression
 */
export function setRequestCompressionConfig(config) {
    Object.assign(requestCompressionConfig, config ?? {});
}

/** @param {RequestInit} request */
export async function compressRequest(request) {
    const { enabled, minPayloadSize, maxPayloadSize, timeout } = requestCompressionConfig;
    const { body } = request;
    if (!enabled || typeof CompressionStream === 'undefined' || typeof body !== 'string' || !body) return request;
    if (body.length * 3 < minPayloadSize || (maxPayloadSize && body.length > maxPayloadSize)) return request;

    const blob = new Blob([body]);
    if (blob.size < minPayloadSize || (maxPayloadSize && blob.size > maxPayloadSize)) return request;
    const headers = new Headers(request.headers);
    if (headers.has('Content-Encoding')) return request;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
        const stream = blob.stream().pipeThrough(new CompressionStream('gzip'), { signal: controller.signal });
        const compressed = await new Response(stream).arrayBuffer();
        if (controller.signal.aborted || compressed.byteLength >= blob.size) return request;
        headers.set('Content-Encoding', 'gzip');
        return { ...request, headers, body: compressed };
    } catch (error) {
        console.warn('Failed to compress request body, using plain request.', error);
        return request;
    } finally {
        clearTimeout(timer);
    }
}

// A small edit, rename or delete must not overtake an earlier save that is still compressing.
// Settings can be written independently of chat files.
function orderedWrites(timeout = 0) {
    let pending = Promise.resolve();
    /**
     * @param {string} url
     * @param {RequestInit} request
     */
    const send = (url, request) =>
        send.run(async (signal) => {
            const init = url.endsWith('/save') ? await compressRequest(request) : request;
            return fetch(url, signal ? { ...init, signal } : init);
        });
    /** @param {(signal?: AbortSignal) => Promise<Response>} task */
    send.run = (task) => {
        // Start the timeout when the write reaches the front. Abort its fetch so later edits can run.
        const response = pending.then(() => task(timeout ? AbortSignal.timeout(timeout) : undefined));
        pending = response.then(
            () => {},
            () => {},
        );
        return response;
    };
    send.idle = () => pending;
    return send;
}

export const sendChatWrite = orderedWrites(60_000);
export const queueSettingsWrite = orderedWrites().run;
