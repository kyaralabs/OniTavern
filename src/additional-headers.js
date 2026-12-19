import { TEXTGEN_TYPES } from './constants.js';
import { SECRET_KEYS, readSecret } from './endpoints/secrets.js';
import { getConfigValue } from './util.js';

/**
 * Secret keys of the local servers that Vector Storage and Image Captioning call.
 * Their saved key is sent as a bearer token.
 */
const SECRET_KEYS_BY_TYPE = {
    [TEXTGEN_TYPES.VLLM]: SECRET_KEYS.VLLM,
    [TEXTGEN_TYPES.LLAMACPP]: SECRET_KEYS.LLAMACPP,
    [TEXTGEN_TYPES.KOBOLDCPP]: SECRET_KEYS.KOBOLDCPP,
};

/**
 * Adds the local provider key and any per-host header overrides.
 * @param {object} requestHeaders Request headers
 * @param {string} type API type
 * @param {string|null} server API server for new request
 * @param {import('./users.js').UserDirectoryList} directories User directories
 * @param {string|null} secretId Secret ID for the request (optional, used for some API types to determine which secret to use)
 */
export function setAdditionalHeadersByType(requestHeaders, type, server, directories, secretId = null) {
    const secretKey = SECRET_KEYS_BY_TYPE[type];
    const apiKey = secretKey ? readSecret(directories, secretKey, secretId) : '';
    if (apiKey) {
        requestHeaders.Authorization = `Bearer ${apiKey}`;
    }

    const host = server && URL.parse(server)?.host;
    if (host) {
        const overrides = getConfigValue('requestOverrides', []);
        const match = Array.isArray(overrides) && overrides.find((entry) => entry?.hosts?.includes?.(host));
        Object.assign(requestHeaders, match?.headers);
    }
}
