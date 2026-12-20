import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.js';
import {
    connectToMock,
    openConnectedApp,
    openCharacter,
    SERAPHINA,
    sendMessage,
    lastMessage,
} from './journey-utils.js';

test('a removed image source switches once and preserves prompts, styles and local workflows', async ({
    page,
    server,
    mock,
}) => {
    const kept = {
        style: 'Ink',
        styles: [{ name: 'Ink', prefix: 'black ink', negative: 'color' }],
        prompts: { 0: 'Custom portrait' },
        comfy_url: 'http://pictures.example',
        comfy_workflow: 'My workflow.json',
        comfy_placeholders: [{ find: 'color', replace: 'red' }],
        openai_quality_gpt: 'high',
        width: 768,
    };
    connectToMock(server, mock);
    server.changeSettings((settings) => {
        settings.extension_settings.disabledExtensions = [];
        settings.extension_settings.sd = {
            ...kept,
            source: 'drawthings',
            drawthings_url: 'http://old.example',
            drawthings_auth: 'old',
            model: 'old-model',
            comfy_type: 'standard',
            openai_duration: '4',
            bfl_upsampling: true,
        };
    });
    await page.route('**/api/sd/**', (route) => route.fulfill({ json: [] }));
    await openConnectedApp(page);
    const notice = page.locator('.toast-info').filter({ hasText: /drawthings.*auto/i });
    await expect(notice).toHaveCount(1);
    await expect(page.locator('#sd_source')).toHaveValue('auto');
    await expect(page.locator('#sd_source option')).toHaveCount(7);
    const saved = () =>
        JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8')).extension_settings.sd;
    await expect.poll(() => saved().source).toBe('auto');
    expect(saved()).toMatchObject(kept);
    expect(saved().model).not.toBe('old-model');
    for (const key of ['drawthings_url', 'drawthings_auth', 'comfy_type', 'openai_duration', 'bfl_upsampling']) {
        expect(saved()).not.toHaveProperty(key);
    }
    await openConnectedApp(page);
    await expect(notice).toHaveCount(0);
    await sendMessage(page, '/imagine-source pollinations');
    await expect(page.locator('.toast-error')).toContainText(/pollinations.*no longer supported/i);
    await expect(page.locator('#sd_source')).toHaveValue('auto');
});

test('imagine submits the saved ComfyUI workflow and switches to OpenRouter for a hosted image', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    server.changeSettings((settings) => {
        settings.extension_settings.disabledExtensions = [];
        settings.extension_settings.sd = {
            source: 'comfy',
            comfy_url: 'http://pictures.example',
            comfy_workflow: 'Ink.json',
            model: 'ink.safetensors',
            seed: 27,
            prompt_prefix: 'ink',
            negative_prompt: 'color',
            width: 768,
            height: 512,
        };
    });
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    await page.route('**/api/secrets/read', (route) =>
        route.fulfill({ json: { api_key_openrouter: [{ id: 'test', active: true }] } }),
    );
    await page.route('**/api/sd/comfy/*', (route) => route.fulfill({ json: [] }));
    await page.route('**/api/sd/comfy/models', (route) =>
        route.fulfill({ json: [{ value: 'ink.safetensors', text: 'Ink' }] }),
    );
    await page.route('**/api/sd/comfy/workflows', (route) => route.fulfill({ json: ['Ink.json'] }));
    await page.route('**/api/sd/comfy/workflow', (route) =>
        route.fulfill({
            json: JSON.stringify({
                text: '%prompt%',
                negative: '%negative_prompt%',
                model: '%model%',
                seed: '%seed%',
                width: '%width%',
            }),
        }),
    );
    await page.route('**/api/sd/comfy/generate', (route) => route.fulfill({ json: { format: 'png', data: pixel } }));
    await page.route('**/api/openrouter/models/image', (route) =>
        route.fulfill({ json: [{ value: 'hosted/ink', text: 'Hosted Ink' }] }),
    );
    await page.route('**/api/openrouter/image/generate', (route) => route.fulfill({ json: { image: pixel } }));
    await openConnectedApp(page);
    await openCharacter(page, SERAPHINA.name);
    await page.route(
        '**/api/sd/comfy/workflow',
        (route) => route.fulfill({ status: 500, body: 'Cannot read Ink.json' }),
        { times: 1 },
    );
    await sendMessage(page, '/imagine lighthouse');
    await expect(page.locator('.toast-error')).toHaveText([/Cannot read Ink.json/]);
    const workflow = page.waitForRequest('**/api/sd/comfy/workflow');
    const local = page.waitForRequest('**/api/sd/comfy/generate');
    await sendMessage(page, '/imagine lighthouse');
    expect((await workflow).postDataJSON()).toEqual({ file_name: 'Ink.json' });
    const body = (await local).postDataJSON();
    expect(body.url).toBe('http://pictures.example');
    expect(JSON.parse(body.prompt)).toEqual({
        prompt: { text: 'ink, lighthouse', negative: 'color', model: 'ink.safetensors', seed: 27, width: 768 },
    });
    await expect(lastMessage(page).locator('.mes_img')).toBeVisible();
    await sendMessage(page, '/imagine-source openrouter');
    await expect(page.locator('#sd_model')).toHaveValue('hosted/ink');
    const hosted = page.waitForRequest('**/api/openrouter/image/generate');
    await sendMessage(page, '/imagine harbor');
    expect((await hosted).postDataJSON()).toEqual({ model: 'hosted/ink', prompt: 'ink, harbor', aspect_ratio: '3:2' });
    await expect(page.locator('#chat .mes_img')).toHaveCount(2);
});

test('ComfyUI shows refused fields without opening the workflow editor', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    server.changeSettings((settings) => {
        settings.extension_settings.disabledExtensions = [];
        settings.extension_settings.sd = {
            source: 'comfy',
            comfy_url: 'http://pictures.example',
            comfy_workflow: 'Ink.json',
        };
    });
    await page.route('**/api/sd/comfy/*', (route) => route.fulfill({ json: [] }));
    await page.route('**/api/sd/comfy/workflows', (route) => route.fulfill({ json: ['Ink.json'] }));
    await openConnectedApp(page);
    for (const [endpoint, button, field] of [
        ['ping', '#sd_comfy_validate', 'url'],
        ['workflow', '#sd_comfy_open_workflow_editor', 'file_name'],
    ]) {
        await page.route('**/api/sd/comfy/' + endpoint, (route) => route.continue({ postData: '{}' }));
        await page.locator(button).dispatchEvent('click');
        await expect(
            page.locator('.toast-error').filter({ hasText: `Invalid request: body.${field} (expected string)` }),
        ).toBeVisible();
    }
    await expect(page.locator('#sd_comfy_workflow_editor_workflow')).toHaveCount(0);
});
