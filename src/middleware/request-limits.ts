import { MIMEType } from 'node:util';
import bodyParser from 'body-parser';
import type { Next } from 'hono';
import { HTTPException } from 'hono/http-exception';

import { type Context, type Middleware, nodeMiddleware } from '../routing.ts';

export const MiB = 1024 * 1024;

function limits(body: number, file = 0) {
    const limit = body * MiB;
    return {
        body,
        file,
        json: nodeMiddleware(bodyParser.json({ limit })),
        urlencoded: nodeMiddleware(bodyParser.urlencoded({ extended: true, limit })),
    };
}

// MiB of decoded body, then MiB of uploaded file. Only a POST listed with a file limit can store one.
const standard = limits(8);
const routes = new Map([
    ['/api/avatars/upload', limits(8, 32)],
    ['/api/backgrounds/upload', limits(8, 256)],
    ['/api/characters/create', limits(64, 32)],
    ['/api/characters/edit', limits(64, 32)],
    ['/api/characters/edit-avatar', limits(8, 32)],
    ['/api/characters/import', limits(8, 256)],
    ['/api/characters/merge-attributes', limits(64)],
    ['/api/chats/import', limits(8, 128)],
    ['/api/chats/group/import', limits(8, 128)],
    ['/api/chats/save', limits(256)],
    ['/api/chats/group/save', limits(256)],
    ['/api/sprites/upload', limits(8, 32)],
    ['/api/sprites/upload-zip', limits(8, 256)],
    ['/api/worldinfo/import', limits(64, 32)],
    ['/api/worldinfo/edit', limits(64)],
    ['/api/settings/save', limits(64)],
    ['/api/users/change-avatar', limits(64)],

    // A 350 MiB attachment takes nearly 467 MiB as base64, before the JSON wrapper.
    ['/api/files/upload', limits(500)],
    ['/api/images/upload', limits(500)],

    ['/api/backends/chat-completions/generate', limits(256)],
    ['/api/backends/kobold/embed', limits(64)],
    ['/api/vector/insert', limits(128)],
    ['/api/vector/query', limits(64)],
    ['/api/vector/query-multi', limits(64)],
    ['/api/anthropic/caption-image', limits(128)],
    ['/api/google/caption-image', limits(128)],
    ['/api/ollama/caption-image', limits(128)],
    ['/api/openai/caption-image', limits(128)],
    ['/api/openai/generate-image', limits(128)],
    ['/api/openrouter/image/generate', limits(128)],
    ['/api/sd/comfy/save-workflow', limits(64)],
    ['/api/sd/comfy/generate', limits(128)],
    ['/api/sd/generate', limits(128)],
    ['/api/sd/nanogpt/generate', limits(128)],
    ['/api/speech/elevenlabs/voices/add', limits(128)],
]);

export function requestLimits(c: Context) {
    // Use the same path Hono matched, including its case and slash normalization.
    return c.req.method === 'POST' ? (routes.get(c.req.path) ?? standard) : standard;
}

async function parse(c: Context, next: Next, format: 'json' | 'urlencoded') {
    const rule = requestLimits(c);
    try {
        return await rule[format](c, next);
    } catch (error) {
        if (error instanceof Error && 'type' in error && error.type === 'entity.too.large') {
            return c.text(`Request body exceeds the ${rule.body} MiB limit.`, 413);
        }
        throw error;
    }
}

export const jsonParser: Middleware = async (c, next) => {
    const { incoming } = c.env;
    // Keep an empty object for requests the parsers skip.
    incoming.body ??= {};
    const { headers } = incoming;
    const contentType = headers['content-type'] ?? '';
    const type = contentType.split(';', 1)[0].trim().toLowerCase();
    if (type === 'application/json' || type === 'application/x-www-form-urlencoded') {
        // body-parser 2 also accepts Brotli, Zstandard and Latin-1 forms. Keep the existing request formats.
        if (headers['content-length'] || headers['transfer-encoding']) {
            const encoding = headers['content-encoding']?.toLowerCase();
            if (encoding && !['identity', 'gzip', 'deflate'].includes(encoding)) throw new HTTPException(415);
            if (type === 'application/x-www-form-urlencoded') {
                const charset = new MIMEType(contentType).params.get('charset');
                if (charset && charset.toLowerCase() !== 'utf-8') throw new HTTPException(415);
            }
        }
    } else if (!type.startsWith('multipart/')) {
        // Unknown media types still produce an empty body. Count their bytes without storing them.
        const { body } = requestLimits(c);
        const limit = body * MiB;
        let size = Number(headers['content-length'] ?? 0);
        if (headers['transfer-encoding']) {
            for await (const chunk of incoming.iterator({ destroyOnReturn: false })) {
                size += chunk.length;
                if (size > limit) break;
            }
        }
        if (size > limit) {
            incoming.resume();
            return c.text(`Request body exceeds the ${body} MiB limit.`, 413);
        }
    }
    return parse(c, next, 'json');
};
export const urlencodedParser: Middleware = (c, next) => parse(c, next, 'urlencoded');
