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
async function compressRequest(request) {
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
        if (compressed.byteLength >= blob.size) return request;
        headers.set('Content-Encoding', 'gzip');
        return { ...request, headers, body: compressed };
    } catch (error) {
        console.warn('Failed to compress request body, using plain request.', error);
        return request;
    } finally {
        clearTimeout(timer);
    }
}

/** @type {Map<string, Promise<Response>>} */
const pending = new Map();

/**
 * Keep saves to the same endpoint in order even if only the first one needs compression.
 * @param {string} url
 * @param {RequestInit} request
 */
export async function sendSave(url, request) {
    const previous = pending.get(url);
    const save = async () => fetch(url, await compressRequest(request));
    const result = previous ? previous.then(save, save) : save();
    pending.set(url, result);
    try {
        return await result;
    } finally {
        if (pending.get(url) === result) pending.delete(url);
    }
}
