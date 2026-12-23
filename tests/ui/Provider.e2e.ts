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
