import path from 'node:path';
import type { Page } from '@playwright/test';
import { build } from 'vite';
import { REPO_ROOT } from '../util/test-server.ts';

type Probes = typeof import('./browser/index.ts');

// Internal events, parser state and per-byte updates are not visible in the DOM.
// Bundle only these probes for Chromium, using the same app modules as the UI.
async function bundle() {
    const result = await build({
        root: path.join(REPO_ROOT, 'web'),
        logLevel: 'silent',
        resolve: { alias: { '#shared/generation.js': path.join(import.meta.dirname, 'browser/hooks.ts') } },
        build: {
            write: false,
            rolldownOptions: {
                input: path.join(import.meta.dirname, 'browser/index.ts'),
                preserveEntrySignatures: 'strict',
                output: { codeSplitting: false },
            },
        },
    });
    if (!('output' in result)) throw new Error('Expected an in-memory test bundle');
    const entry = result.output.find((file) => file.type === 'chunk' && file.isEntry);
    if (!entry || entry.type !== 'chunk') throw new Error('Missing test entry');
    return entry.code;
}

let code: Promise<string> | undefined;
export async function probe<K extends keyof Probes>(page: Page, name: K, ...args: Parameters<Probes[K]>) {
    const url = '/golden-probes.js';
    code ??= bundle();
    const body = await code;
    await page.route('**' + url, (route) => route.fulfill({ contentType: 'text/javascript', body }));
    return page.evaluate(
        async ({ url, name, args }) => {
            const module = await import(url);
            return module[name](...args);
        },
        { url, name, args },
    ) as Promise<Awaited<ReturnType<Probes[K]>>>;
}
