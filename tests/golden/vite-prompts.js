import path from 'node:path';
import { build } from 'vite';
import { expect } from '../util/e2e-fixtures.js';
import { REPO_ROOT } from '../util/test-server.js';
import { openGoldenApp } from './legacy-actions.js';

// Keep the same module graph and class identities across all of the page's imports.
const entries = [
    'chat-completion.js',
    'chat-completion-history.js',
    'chat-completion-messages.js',
    'chat-completion-prompts.js',
    'chat-completion-models.js',
    'chat-completion-request.js',
    'model-limits.js',
    'generation.js',
    'generation-parameters.js',
    'prompt-constants.js',
    'prompt-defaults.js',
    'tokenizers.js',
    'strings.js',
    'regex.js',
    'world-info-activation.js',
    'world-info-character-filter.js',
    'world-info-entries.js',
    'world-info-prompt.js',
    'world-info-timed-effects.js',
    'macros/macro-system.js',
    'macros/runtime.js',
    'macros/variables.js',
    'macros/MacroRegistry.js',
    'macros/MacroLexer.js',
    'macros/MacroFlags.js',
    'macros/MacroCstWalker.js',
    'macros/chat-macros.js',
];

async function buildPrompts() {
    const result = await build({
        root: path.join(REPO_ROOT, 'web'),
        logLevel: 'silent',
        build: {
            write: false,
            rolldownOptions: {
                input: Object.fromEntries(entries.map((name) => [name.slice(0, -3), `#shared/${name}`])),
                preserveEntrySignatures: 'strict',
                output: { entryFileNames: '[name].js' },
            },
        },
    });
    if (!('output' in result)) throw new Error('Expected an in-memory Vite build');
    return new Map(result.output.filter((file) => file.type === 'chunk').map((file) => [file.fileName, file.code]));
}

/** @type {Awaited<ReturnType<typeof buildPrompts>>} */
let chunks;

/**
 * Until /next can generate, the current page supplies the same actions, state and callbacks for both builds.
 * @param {import('@playwright/test').Page} page
 */
export async function openGoldenAppWithVite(page) {
    chunks ??= await buildPrompts();
    const loaded = new Set();
    await page.route('**/shared/engine/**', (route) => {
        const name = new URL(route.request().url()).pathname.split('/shared/engine/')[1];
        const body = chunks.get(name);
        if (!body) return route.continue();
        loaded.add(name);
        return route.fulfill({ contentType: 'text/javascript', body });
    });
    await openGoldenApp(page);
    expect([...loaded]).toEqual(expect.arrayContaining(entries));
}
