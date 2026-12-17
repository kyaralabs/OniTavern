/**
 * Runs once before the Playwright tests: starts a server once, so that webpack compiles the frontend libraries into
 * the shared cache (tests/.cache/webpack) before the workers copy it. Without this, every worker would compile them
 * on its own, at the same time.
 */
import fs from 'node:fs';
import { createDataRoot, startServer } from './test-server.js';

export default async function globalSetup() {
    const dataRoot = createDataRoot();
    try {
        const server = await startServer({ dataRoot, timeoutMs: 180_000 });
        await server.stop();
    } finally {
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
}
