import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openChat, openGoldenApp, requestEachModel } from './legacy-actions.js';
import { openGoldenAppWithVite } from './vite-prompts.ts';

for (const [mode, open] of Object.entries({ native: openGoldenApp, Vite: openGoldenAppWithVite })) {
    test(`model limits and generation requests (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url);
        await open(page);
        await openChat(page, { avatar: 'Vela.png', chat: 'Vela - 2025-07-01@09h00m00s' });

        const bodies: (string | null)[] = [];
        // Applying each model schedules a save. Keep these temporary settings out of the next test's data.
        await page.route('**/api/settings/save', (route) => route.fulfill({ json: { result: 'ok' } }));
        await page.route('**/api/{openrouter,nanogpt}/models/providers', (route) => route.fulfill({ json: [] }));
        await page.route('**/api/backends/chat-completions/generate', (route) => {
            bodies.push(route.request().postData());
            return route.fulfill({ json: { choices: [{ message: { content: 'ok' } }] } });
        });
        const { limits, overrides } = await requestEachModel(page);
        const names = Object.keys(limits);
        expect(bodies).toHaveLength(names.length);
        // Keep the exact POST bytes on one line per source, including property order and omissions.
        const requests = names.map((name, i) => `    "${name}": ${bodies[i]}`);
        expect('{\n' + requests.join(',\n') + '\n}\n').toMatchSnapshot('generation-parameters.json');
        expect(JSON.stringify(limits, null, 4) + '\n').toMatchSnapshot('model-limits.json');
        expect('[\n    ' + overrides.join(',\n    ') + '\n]\n').toMatchSnapshot('model-overrides.json');
    });
}
