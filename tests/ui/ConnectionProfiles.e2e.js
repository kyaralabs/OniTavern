import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.ts';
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

test('a saved CometAPI connection stays offline until the user chooses Custom', async ({ page, server }) => {
    const saved = {
        cometapi_model: 'old-model',
        additional_parameters: { cometapi: { include_body: 'old: true' } },
        custom_url: 'https://custom.invalid/v1',
        custom_model: 'local',
    };
    server.changeSettings((s) => {
        s.power_user.auto_connect = true;
        Object.assign(s.oai_settings, saved, { chat_completion_source: 'cometapi' });
    });
    const keys = {
        api_key_cometapi: [{ id: 'old-id', value: 'old-key', label: 'Old', active: true }],
        api_key_custom: [{ id: 'custom-id', value: 'custom-key', label: 'Custom', active: true }],
    };
    const secrets = path.join(server.userDir, 'secrets.json');
    fs.writeFileSync(secrets, JSON.stringify(keys));
    /** @type {string[]} */
    const requests = [];
    await page.route('**/api/backends/chat-completions/**', (route) => {
        requests.push(route.request().url());
        return route.fulfill({ json: { data: [] } });
    });
    await openApp(page);
    await page.locator('#API-status-top').click();
    await expect(page.locator('#chat_completion_source_notice')).toContainText('CometAPI was removed');
    await expect(page.locator('#api_button_openai')).toBeHidden();
    await expect(page.locator('#custom_api_url_text')).toBeHidden();
    expect(await runScript(page, '/secret-id key=api_key_cometapi')).toBe('old-id');
    await page.evaluate(async () => {
        const { saveSettings, saveSettingsDebounced } = await import('/script.js');
        await saveSettingsDebounced.flush();
        await saveSettings();
    });
    await page.goto('/next#connections');
    await expect(page.getByText(/CometAPI was removed/)).toBeVisible();
    await expect(page.getByLabel('Base URL')).toHaveValue(saved.custom_url);
    await expect(page.getByLabel('Model ID')).toHaveValue(saved.custom_model);
    await page.getByRole('button', { name: 'Save and use Custom' }).click();
    await expect(page.getByText('Custom connection saved')).toBeVisible();
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.oai_settings).toMatchObject({ ...saved, chat_completion_source: 'custom' });
    expect(JSON.parse(fs.readFileSync(secrets, 'utf8'))).toEqual(keys);
    expect(requests).toEqual([]);
});

test('a retired profile or bound preset cannot overwrite the current connection', async ({ page, server }) => {
    const profile = { id: 'old', name: 'Old', mode: 'cc', api: 'cometapi', model: 'wrong', exclude: ['api'] };
    const active = { id: 'local', name: 'Local', mode: 'cc', api: 'custom', model: 'local', preset: 'Legacy' };
    const connection = {
        chat_completion_source: 'custom',
        custom_model: 'local',
        custom_url: 'https://local.invalid/v1',
    };
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        s.extension_settings.connectionManager = { profiles: [profile, active] };
        Object.assign(s.oai_settings, connection, { bind_preset_to_connection: true });
    });
    fs.writeFileSync(
        path.join(server.userDir, 'OpenAI Settings/Legacy.json'),
        JSON.stringify({
            chat_completion_source: 'cometapi',
            custom_url: 'https://wrong.invalid',
            custom_model: 'wrong',
            temperature: 0.41,
        }),
    );
    await page.route('**/api/backends/chat-completions/status', (route) => route.fulfill({ json: { data: [] } }));
    await openApp(page);
    await page.locator('#API-status-top').click();
    await page.locator('#connection_profiles').selectOption('old');
    await expect(page.locator('.toast-message').filter({ hasText: 'This profile uses CometAPI' })).toBeVisible();
    expect(await runScript(page, '/api cometapi')).toBe('');
    expect(await runScript(page, '/profile Old')).toBe('');
    await runScript(page, '/preset Legacy');
    const current = await page.evaluate(async () => (await import('/scripts/openai.js')).oai_settings);
    expect(current).toMatchObject({ ...connection, temp_openai: 0.41 });
    // A profile request can use the preset without applying it to the page.
    expect(await send(page, active.id, true)).toMatchObject({ custom_url: connection.custom_url, temperature: 0.41 });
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
