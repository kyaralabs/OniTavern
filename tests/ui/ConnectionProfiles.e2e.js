import { test, expect, openApp } from '../util/e2e-fixtures.js';
import { runScript } from '../golden/legacy-actions.js';

const generation = '**/api/backends/chat-completions/generate';

/** @param {import('@playwright/test').Page} page @param {string} id @param {boolean} includePreset */
async function send(page, id, includePreset) {
    const request = page.waitForRequest(generation);
    await page.evaluate(
        async ({ id, includePreset }) => {
            const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
            await ConnectionManagerRequestService.sendRequest(id, 'test', 20, { includePreset });
        },
        { id, includePreset },
    );
    return (await request).postDataJSON();
}

test.beforeEach(async ({ page }) => {
    await page.route(generation, (route) => route.fulfill({ json: { choices: [{ message: { content: 'ok' } }] } }));
});

test('OpenRouter profiles save and clear providers and parameters independently', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        s.oai_settings.chat_completion_source = 'openrouter';
        s.oai_settings.openrouter_providers = ['Novita', 'Anthropic'];
        s.oai_settings.additional_parameters = { openrouter: { include_body: 'user: {{user}}' } };
    });
    await page.route('**/api/openrouter/models/providers', (route) => route.fulfill({ json: ['Novita'] }));
    await openApp(page);
    expect(await runScript(page, '/openrouter-providers')).toBe('["Novita","Anthropic"]');
    const choices = page.locator('#openrouter_providers_chat + .select2 .select2-selection__choice');
    expect(await choices.evaluateAll((items) => items.map((item) => item.getAttribute('title')))).toEqual([
        'Novita',
        'Anthropic',
    ]);
    await runScript(page, '/profile-create Saved');
    const saved = JSON.parse(String(await runScript(page, '/profile-get Saved')));
    expect(saved['openrouter-providers']).toBe('["Novita","Anthropic"]');
    expect(JSON.parse(saved['additional-parameters']).include_body).toBe('user: {{user}}');

    await runScript(page, '/openrouter-providers []');
    await runScript(page, '/additional-parameters force=true');
    await runScript(page, '/profile-create Empty');
    const empty = JSON.parse(String(await runScript(page, '/profile-get Empty')));
    expect(empty['openrouter-providers']).toBe('[]');
    expect(empty['additional-parameters']).toBe('');

    for (const includePreset of [false, true]) {
        expect(await send(page, saved.id, includePreset)).toMatchObject({
            provider: ['Novita', 'Anthropic'],
            additional_parameters: { include_body: 'user: User' },
        });
    }
    await runScript(page, '/profile timeout=0 Saved');
    expect(await runScript(page, '/openrouter-providers')).toBe('["Novita","Anthropic"]');
    expect(await runScript(page, '/additional-parameters')).toBe(saved['additional-parameters']);
    for (const includePreset of [false, true]) {
        const payload = await send(page, empty.id, includePreset);
        expect(payload.provider).toEqual([]);
        expect(payload.additional_parameters?.include_body).toBeFalsy();
    }
    await page.evaluate(async (id) => {
        const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
        const profile = ConnectionManagerRequestService.getProfile(id);
        delete profile['openrouter-providers'];
    }, saved.id);
    await runScript(page, '/openrouter-providers ["Anthropic"]');
    expect((await send(page, saved.id, false)).provider).toEqual(['Anthropic']);

    await runScript(page, '/profile timeout=0 Empty');
    expect(await runScript(page, '/openrouter-providers')).toBe('[]');
    expect(await runScript(page, '/additional-parameters')).toBe('');

    await runScript(page, '/api quiet=true deepseek');
    await runScript(page, '/profile-update');
    expect(JSON.parse(String(await runScript(page, '/profile-get Empty')))).not.toHaveProperty('openrouter-providers');
});

test('Custom profile requests use saved, cleared and excluded fields ahead of the active connection', async ({
    page,
    server,
}) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'custom',
            custom_include_headers: 'X-Name: {{user}}',
            custom_model: 'local',
            custom_prompt_post_processing: '',
        });
    });
    await openApp(page);
    await runScript(page, '/profile-create Local');
    const saved = JSON.parse(String(await runScript(page, '/profile-get Local')));
    expect(saved['prompt-post-processing']).toBe('');
    await runScript(page, '/prompt-post-processing merge');
    await runScript(page, '/additional-parameters force=true');
    await runScript(page, '/profile timeout=0 Local');
    expect(await runScript(page, '/prompt-post-processing')).toBe('none');
    await runScript(page, '/additional-parameters include_headers="X-Name: active"');
    await page.evaluate(async (id) => {
        const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        const profile = ConnectionManagerRequestService.getProfile(id);
        profile['prompt-post-processing'] = 'none';
        const preset = getPresetManager('openai').getCompletionPresetByName(profile.preset);
        preset.custom_include_headers = 'X-Name: preset';
        preset.custom_prompt_post_processing = 'merge';
    }, saved.id);

    for (const includePreset of [false, true]) {
        const payload = await send(page, saved.id, includePreset);
        expect(payload).toMatchObject({ custom_include_headers: 'X-Name: User', custom_prompt_post_processing: '' });
        expect(payload).not.toHaveProperty('additional_parameters');
    }
    await page.evaluate(async (id) => {
        const { ConnectionManagerRequestService } = await import('/scripts/extensions/shared.js');
        const profile = ConnectionManagerRequestService.getProfile(id);
        profile.exclude = ['additional-parameters', 'prompt-post-processing'];
    }, saved.id);
    expect(await send(page, saved.id, true)).toMatchObject({
        custom_include_headers: 'X-Name: preset',
        custom_prompt_post_processing: 'merge',
    });
    expect((await send(page, saved.id, false)).custom_include_headers).toBe('X-Name: active');
});

test('OpenAI profile requests keep the caller’s limit with or without a preset', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.auto_connect = false;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'openai',
            openai_model: 'gpt-6.1-sol',
            openai_token_limit_parameter: 'auto',
        });
    });
    await openApp(page);
    await runScript(page, '/profile-create Modern');
    const { id } = JSON.parse(String(await runScript(page, '/profile-get Modern')));
    await runScript(page, '/model gpt-4o');
    for (const includePreset of [false, true]) {
        const payload = await send(page, id, includePreset);
        expect(payload).toMatchObject({ model: 'gpt-6.1-sol', max_completion_tokens: 20 });
        expect(payload).not.toHaveProperty('max_tokens');
    }
    await page.locator('#API-status-top').click();
    await page.locator('#openai_token_limit_parameter').selectOption('max_tokens');
    const manual = await send(page, id, false);
    expect(manual.max_tokens).toBe(20);
    expect(manual).not.toHaveProperty('max_completion_tokens');
});
