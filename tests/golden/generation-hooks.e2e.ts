import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, openGoldenApp } from './legacy-actions.js';
import { readGenerationHooks, readGenerationStops } from './legacy-generation-hooks.js';
import { openGoldenAppWithVite } from './vite-prompts.ts';

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test(`quiet generation and prompt hooks (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url);
        await open(page);
        // Opening the chat can schedule a separate preview that also fires World Info and filter hooks.
        await page.evaluate(async () => {
            const { promptManager } = await import('/scripts/openai.js');
            promptManager.tryGenerate = async () => {};
        });
        await openChat(page, { avatar: 'Mira.png', chat: 'Mira - 2025-06-01@18h30m00s' });

        const hooks = await readGenerationHooks(page);
        expect(mock.generations).toHaveLength(1);
        const result = { hooks, request: mock.generations[0].body };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('generation-hooks.json');
    });

    test(`interceptor cancellation and dry run (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url);
        await open(page);
        await openChat(page, { avatar: 'Vela.png', chat: 'Vela - 2025-07-01@09h00m00s' });

        const hooks = await readGenerationStops(page);
        expect(mock.generations).toHaveLength(0);
        expect(JSON.stringify(hooks, null, 4) + '\n').toMatchSnapshot('generation-preview.json');
    });
}
