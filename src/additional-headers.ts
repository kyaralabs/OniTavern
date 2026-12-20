import type { UserDirectoryList } from './users.js';
import { TEXTGEN_TYPES } from './constants.ts';
import { SECRET_KEYS, readSecret } from './endpoints/secrets.js';
import { getConfigValue } from './util.js';

/**
 * Secret keys of the local servers that Vector Storage and Image Captioning call.
 * Their saved key is sent as a bearer token.
 */
const SECRET_KEYS_BY_TYPE: Partial<Record<string, string>> = {
    [TEXTGEN_TYPES.VLLM]: SECRET_KEYS.VLLM,
    [TEXTGEN_TYPES.LLAMACPP]: SECRET_KEYS.LLAMACPP,
    [TEXTGEN_TYPES.KOBOLDCPP]: SECRET_KEYS.KOBOLDCPP,
};

type HeaderOverride = { hosts?: string[]; headers?: Record<string, string> };

/**
 * Adds the local provider key and any per-host header overrides.
 * @param secretId Selects a saved key for providers with multiple keys.
 */
export function setAdditionalHeadersByType(
    requestHeaders: Record<string, string>,
    type: string,
    server: string | null,
    directories: UserDirectoryList,
    secretId: string | null = null,
) {
    const secretKey = SECRET_KEYS_BY_TYPE[type];
    const apiKey = secretKey ? readSecret(directories, secretKey, secretId) : '';
    if (apiKey) {
        requestHeaders.Authorization = `Bearer ${apiKey}`;
    }

    const host = server && URL.parse(server)?.host;
    if (!host) return;

    const overrides: HeaderOverride[] = getConfigValue('requestOverrides', []);
    if (!Array.isArray(overrides)) return;

    const match = overrides.find((entry) => entry?.hosts?.includes?.(host));
    Object.assign(requestHeaders, match?.headers);
}
