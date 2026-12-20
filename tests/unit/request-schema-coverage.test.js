import fs from 'node:fs';
import { expect, test } from 'vitest';
import { z } from 'zod';

import { pages, privateRoutes, usersPublic } from '../../src/schemas/index.ts';
import { usersAdmin } from '../../src/schemas/users-admin.ts';

// An empty declaration is intentional only for handlers that read no input.
// Keep this independent of the registry so replacing a schema with {} fails too.
const noInput = [
    'GET /api/extensions/discover',
    'GET /api/users/me',
    'GET /csrf-token',
    'GET /lib.js',
    'GET /version',
    'POST /api/assets/get',
    'POST /api/avatars/get',
    'POST /api/backends/chat-completions/multimodal-models/aimlapi',
    'POST /api/backends/chat-completions/multimodal-models/chutes',
    'POST /api/backends/chat-completions/multimodal-models/electronhub',
    'POST /api/backends/chat-completions/multimodal-models/mistral',
    'POST /api/backends/chat-completions/multimodal-models/moonshot',
    'POST /api/backends/chat-completions/multimodal-models/nanogpt',
    'POST /api/backends/chat-completions/multimodal-models/pollinations',
    'POST /api/backends/chat-completions/multimodal-models/xai',
    'POST /api/backgrounds/all',
    'POST /api/backgrounds/folders',
    'POST /api/backups/chat/get',
    'POST /api/characters/all',
    'POST /api/data-maid/report',
    'POST /api/google/list-native-voices',
    'POST /api/groups/all',
    'POST /api/images/folders',
    'POST /api/nanogpt/credits',
    'POST /api/openai/chutes/models/embedding',
    'POST /api/openai/electronhub/models',
    'POST /api/openai/nanogpt/models/embedding',
    'POST /api/openrouter/credits',
    'POST /api/openrouter/models/embedding',
    'POST /api/openrouter/models/image',
    'POST /api/openrouter/models/multimodal',
    'POST /api/sd/comfy/workflows',
    'POST /api/sd/nanogpt/models',
    'POST /api/secrets/read',
    'POST /api/secrets/settings',
    'POST /api/secrets/view',
    'POST /api/settings/get',
    'POST /api/settings/get-snapshots',
    'POST /api/settings/make-snapshot',
    'POST /api/speech/elevenlabs/history',
    'POST /api/speech/elevenlabs/voice-settings',
    'POST /api/speech/elevenlabs/voices',
    'POST /api/stats/get',
    'POST /api/stats/recreate',
    'POST /api/users/get',
    'POST /api/users/list',
    'POST /api/users/logout',
    'POST /api/users/reset-step1',
    'POST /api/vector/purge-all',
];

/** @param {string[]} middleware */
function phaseFor(middleware) {
    // Admin validation runs inside the admin guard. Pages and ping run before the
    // multipart checkers, even though ping itself passes the file guard.
    if (middleware.includes('requireAdminMiddleware')) return 'usersAdmin';
    const upload = middleware.indexOf('multerMiddleware');
    if (upload === -1 || middleware.lastIndexOf('checkRequest') < upload) return 'pages';
    return middleware.includes('requireLoginMiddleware') ? 'privateRoutes' : 'usersPublic';
}

test('every server route declares its inputs in the phase that handles it', () => {
    const manifest = fs.readFileSync(new URL('../contract/routes.txt', import.meta.url), 'utf8');
    // Hono routes HEAD to GET. The manifest adds a trailing slash at router roots.
    const expected = manifest
        .trimEnd()
        .split('\n')
        .slice(1)
        .map((line) => {
            const [method, path, ...middleware] = line.split(' ');
            const route = method + ' ' + (path.replace(/\/$/, '') || '/');
            return phaseFor(middleware) + ' ' + route;
        });
    const actual = [];
    const empty = [];
    for (const [phase, routes] of Object.entries({ pages, usersPublic, usersAdmin, privateRoutes })) {
        for (const [route, inputs] of Object.entries(routes)) {
            actual.push(phase + ' ' + route);
            if (route.startsWith('GET ')) actual.push(phase + ' HEAD ' + route.slice(4));
            if (!Object.keys(inputs).length) empty.push(route);
            for (const [part, schema] of Object.entries(inputs)) {
                expect(['body', 'query', 'params', 'file']).toContain(part);
                expect(schema).toBeInstanceOf(z.ZodType);
            }
        }
    }
    expect(actual.sort()).toEqual(expected.sort());
    expect(empty.sort()).toEqual(noInput);
});
