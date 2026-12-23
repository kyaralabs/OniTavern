import fs from 'node:fs';
import { default_settings } from '../../shared/engine/generation-parameters.js';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';

test('a named proxy is confirmed once, then used for both model discovery and a quiet test', async ({
    page,
    server,
    mock,
}) => {
    server.changeSettings((s) => {
        s.oai_settings.custom_model = 'keep this';
        s.oai_settings.openrouter_model = 'vendor/other';
        s.power_user.auto_connect = false;
    });
    await page.goto('/next#connections');
    await page.getByRole('button', { name: 'Provider OpenRouter' }).click();
    await page.getByRole('button', { name: 'OpenAI', exact: true }).click();
    await page.getByText('Advanced', { exact: true }).click();
    await page.getByLabel('Proxy URL').fill(mock.url);
    await page.getByLabel('Proxy password').fill('proxy-example');
    await page.getByLabel('Save proxy as').fill('Harbour');
    const save = page.getByRole('button', { name: 'Save and use OpenAI' });
    await save.click();
    await expect(page.getByRole('alert')).toContainText('Confirm the proxy');
    await page.getByRole('checkbox', { name: /I trust/ }).check();
    await page.getByLabel('Show external models').check();
    await save.click();
    await expect(page.getByText('OpenAI connection saved')).toBeVisible();
    expect(mock.requests).toEqual([]);

    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByText('Connection checked.')).toBeVisible();
    await page.getByRole('button', { name: /^Model / }).click();
    await page.getByLabel('Find a model').fill('mock');
    await page.getByRole('button', { name: 'mock-model' }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('OpenAI connection saved')).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: /Connection OpenAI/ }).click();
    await page.getByRole('button', { name: 'Send test' }).click();
    await expect(page.getByText('The model replied.')).toBeVisible();
    expect(mock.generations.map((r) => r.body)).toMatchObject([
        { model: 'mock-model', stream: false, messages: [{ role: 'user', content: 'Hi' }] },
    ]);
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'))).toMatchObject({
        selected_proxy: { name: 'Harbour', url: mock.url, password: 'proxy-example' },
        oai_settings: {
            chat_completion_source: 'openai',
            openai_model: 'mock-model',
            custom_model: 'keep this',
            openrouter_model: 'vendor/other',
            reverse_proxy: mock.url,
            proxy_password: 'proxy-example',
        },
    });

    await page.getByText('Advanced', { exact: true }).click();
    await page.getByLabel('Show external models').uncheck();
    const fallback = default_settings.openai_model;
    await expect(page.getByRole('button', { name: 'Model ' + fallback })).toBeVisible();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('OpenAI connection saved')).toBeVisible();
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8')).oai_settings).toMatchObject({
        show_external_models: false,
        openai_model: fallback,
    });
});

test('changing keys takes effect immediately without saving the provider draft', async ({ page, server }) => {
    const file = path.join(server.userDir, 'secrets.json');
    fs.writeFileSync(
        file,
        JSON.stringify({
            api_key_openai: [{ id: 'existing', active: true, label: 'Personal', value: 'sample-personal' }],
        }),
    );
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        s.oai_settings.chat_completion_source = 'openrouter';
    });
    await page.goto('/next#connections');
    await page.getByRole('button', { name: 'Provider OpenRouter' }).click();
    await page.getByRole('button', { name: 'OpenAI', exact: true }).click();
    await page.getByRole('button', { name: 'API keys Personal' }).click();
    await page.getByRole('button', { name: 'Add key' }).click();
    await page.getByLabel('API key', { exact: true }).fill('sample-work');
    await page.getByLabel('Label (optional)').fill('Work');
    await page.getByRole('button', { name: 'Save key' }).click();
    const active = page.locator('summary').filter({ hasText: 'Active' });
    await expect(active).toContainText('Work');
    await page.getByText('Personal', { exact: true }).click();
    await expect(page.getByRole('button', { name: 'Reveal' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Use this key' }).click();
    await expect(active).toContainText('Personal');
    page.once('dialog', (dialog) => dialog.accept('Home'));
    await page.getByRole('button', { name: 'Rename' }).click();
    await expect(active).toContainText('Home');
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(active).toContainText('Work');
    await page.getByRole('button', { name: 'Connection', exact: true }).click();
    await expect(page.getByRole('button', { name: 'API keys Work' })).toBeVisible();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).api_key_openai).toMatchObject([
        { active: true, label: 'Work', value: 'sample-work' },
    ]);
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.oai_settings.chat_completion_source).toBe('openrouter');
});

test('a stale model is only replaced after saving the suggested live choice', async ({ page, server }) => {
    fs.writeFileSync(
        path.join(server.userDir, 'secrets.json'),
        JSON.stringify({ api_key_groq: [{ id: 'one', active: true, value: 'test' }] }),
    );
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        Object.assign(s.oai_settings, { chat_completion_source: 'groq', groq_model: 'missing' });
    });
    const read = () =>
        JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8')).oai_settings.groq_model;
    await page.route('**/api/backends/chat-completions/status', (r) =>
        r.fulfill({ json: { data: [{ id: 'fast' }, { id: 'small' }] } }),
    );
    await page.goto('/next#connections');
    await page.getByRole('button', { name: /Connection Groq/ }).click();
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByRole('button', { name: 'Model fast' })).toBeVisible();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    expect(read()).toBe('missing');
    await expect(page.getByRole('button', { name: 'Send test' })).toBeDisabled();
    await page.getByRole('button', { name: 'Model missing' }).click();
    await page.getByRole('button', { name: 'small', exact: true }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Groq connection saved')).toBeVisible();
    expect(read()).toBe('small');
    await expect(page.getByRole('button', { name: 'Send test' })).toBeEnabled();
});

test('changing Azure deployments forgets the old model and waits for an explicit check', async ({ page, server }) => {
    fs.writeFileSync(
        path.join(server.userDir, 'secrets.json'),
        JSON.stringify({ api_key_azure_openai: [{ id: 'first', value: 'sample', active: true }] }),
    );
    server.changeSettings((s) => {
        s.power_user.auto_connect = true;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'azure_openai',
            azure_base_url: 'https://azure.example',
            azure_deployment_name: 'old',
            azure_openai_model: 'old-model',
        });
    });
    const checks: unknown[] = [];
    await page.route('**/api/backends/chat-completions/status', async (route) => {
        checks.push(route.request().postDataJSON());
        await route.fulfill({ json: { data: [{ id: 'o3' }] } });
    });
    await page.goto('/next#connections');
    await page.getByRole('button', { name: /Connection Azure/ }).click();
    await page.getByLabel('Deployment name').fill('new');
    await page.getByLabel('API version').fill('2024-10-21');
    const save = page.getByRole('button', { name: 'Save changes' });
    await save.click();
    await expect(page.getByRole('button', { name: 'Send test' })).toBeEnabled();
    expect(checks).toEqual([]);
    await page.getByRole('button', { name: 'Check connection' }).click();
    await expect(page.getByText('Deployment model · o3')).toBeVisible();
    expect(checks).toEqual([
        {
            chat_completion_source: 'azure_openai',
            azure_base_url: 'https://azure.example',
            azure_deployment_name: 'new',
            azure_api_version: '2024-10-21',
        },
    ]);
    await save.click();
    await expect(page.getByRole('button', { name: 'Send test' })).toBeEnabled();
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8')).oai_settings).toMatchObject({
        azure_openai_model: 'o3',
        azure_deployment_name: 'new',
    });
});

test('routing order and extra parameters stay with their provider', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        Object.assign(s.oai_settings, {
            chat_completion_source: 'openrouter',
            openrouter_model: 'vendor/small',
            openrouter_providers: ['Prior'],
            custom_include_body: false,
            additional_parameters: { openrouter: { extra: true }, groq: { include_body: 'top_p: 1' } },
        });
    });
    await page.route('**/api/openrouter/models/providers', (route) => route.fulfill({ json: ['New'] }));
    await page.goto('/next#connections');
    await page.getByText('Advanced', { exact: true }).click();
    await page.getByRole('button', { name: 'Check providers' }).click();
    await expect(page.getByText('Unavailable', { exact: true })).toBeVisible();
    await page.getByLabel('Add provider').selectOption('New');
    await page.getByRole('button', { name: 'Move New up' }).click();
    await page.getByLabel('Allow fallback providers').uncheck();
    await page.getByLabel('FP8', { exact: true }).check();
    await page.getByText('Additional parameters', { exact: true }).click();
    await page.getByLabel('Add or replace body fields').fill('seed: 3');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('OpenRouter connection saved')).toBeVisible();
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8')).oai_settings).toMatchObject({
        openrouter_providers: ['New', 'Prior'],
        openrouter_allow_fallbacks: false,
        openrouter_quantizations: ['fp8'],
        custom_include_body: false,
        additional_parameters: {
            openrouter: { extra: true, include_body: 'seed: 3' },
            groq: { include_body: 'top_p: 1' },
        },
    });
});
