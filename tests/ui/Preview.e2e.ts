import type { Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Settings } from '../../shared/contracts/settings.ts';
import { test, expect, openApp, waitForApp } from '../util/e2e-fixtures.ts';
import { createDataRoot, startServer } from '../util/test-server.ts';

async function chooseCustom(page: Page) {
    await page.getByRole('button', { name: /^Provider / }).click();
    await page.getByRole('button', { name: 'Custom', exact: true }).click();
}

test('changing a saved circle to a portrait leaves unsaved AI edits out of shared settings', async ({
    page,
    server,
}) => {
    server.changeSettings((settings) => {
        settings.power_user.avatar_style = 0;
        settings.oai_settings.custom_model = 'saved';
    });
    await page.goto('/#connections');
    await chooseCustom(page);
    const model = page.getByLabel('Model ID');
    await expect(model).toHaveValue('saved');
    await model.fill('draft');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByText('Layout', { exact: true }).click();
    const shape = page.getByLabel('Avatar shape');
    await expect(shape).toHaveValue('0');
    const saved = page.waitForResponse('**/api/settings/save');
    await shape.selectOption({ label: 'Portrait' });
    expect((await saved).ok()).toBe(true);
    await page.getByRole('button', { name: 'AI', exact: true }).click();
    await expect(model).toHaveValue('draft');
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'))).toMatchObject({
        power_user: { avatar_style: 1 },
        oai_settings: { custom_model: 'saved' },
    });
});

test('a Custom edit survives handoff to the old interface without replacing other settings', async ({
    page,
    server,
}) => {
    const extra = { keep: [null, 'Zoë', { value: 0 }] };
    server.changeSettings((settings) => {
        settings.extra = extra;
        settings.oai_settings.extra = extra;
        settings.oai_settings.custom_include_headers = 'X-Example: test';
        settings.world_info_settings.extra = extra;
    });
    const file = path.join(server.userDir, 'settings.json');
    await openApp(page);
    const couldLeave = await page.evaluate(async () => {
        const { saveSettings, saveSettingsDebounced } = await import('/script.js');
        const { oai_settings } = await import('/scripts/openai.js');
        // Leave with one write outstanding and the next edit still debounced.
        void saveSettings();
        oai_settings.custom_model = 'queued-edit';
        saveSettingsDebounced();
        const allowed = window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
        saveSettingsDebounced.cancel(); // Only writes flushed before leaving can finish.
        return allowed;
    });
    expect(couldLeave).toBe(false);
    await expect
        .poll(() => page.evaluate(async () => (await import('/scripts/browser-settings.js')).hasPendingSettings()))
        .toBe(false);
    await page.goto('/#connections');
    await chooseCustom(page);
    const form = page.getByRole('dialog');
    const model = form.getByLabel('Model ID');
    await expect(model).toHaveValue('queued-edit');
    await form.getByLabel('Base URL').fill('http://localhost:1234/v1');
    await model.fill('local-model');

    // Keep the write in flight when the user asks to switch pages.
    const gate = Promise.withResolvers();
    await page.route(
        '**/api/settings/save',
        async (route) => {
            await gate.promise;
            await route.continue();
        },
        { times: 1 },
    );
    const pending = page.waitForRequest('**/api/settings/save');
    await form.getByRole('button', { name: 'Save and use Custom' }).click();
    await pending;
    await form.getByRole('link', { name: 'Open old interface' }).click();
    await expect(model).toBeDisabled();
    gate.resolve(undefined);
    await expect(page).toHaveURL(server.url + '/old');
    await expect(page.locator('#custom_api_url_text')).toHaveValue('http://localhost:1234/v1');
    await expect(page.locator('#custom_model_id')).toHaveValue('local-model');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
        extra,
        oai_settings: { extra, chat_completion_source: 'custom', custom_include_headers: 'X-Example: test' },
        world_info_settings: { extra },
    });
});

test('old and new tabs both refuse stale settings saves and keep the draft', async ({ page, context, server }) => {
    await openApp(page);
    await page.evaluate(async () => {
        const { saveSettingsDebounced } = await import('/script.js');
        await saveSettingsDebounced.flush();
    });
    const preview = await context.newPage();
    await preview.goto('/#connections');
    await chooseCustom(preview);
    const model = preview.getByLabel('Model ID');
    await model.fill('draft');
    await page.evaluate(async () => {
        const { saveSettings } = await import('/script.js');
        await saveSettings();
    });
    await expect(preview.getByRole('alert')).toContainText('Settings changed in another tab');
    await expect(model).toHaveValue('draft');
    await preview.getByRole('button', { name: 'Reload settings' }).click();
    await chooseCustom(preview);
    await preview.getByLabel('Base URL').fill('http://localhost:1234/v1');
    await model.fill('new-model');
    await preview.getByRole('button', { name: 'Save and use Custom' }).click();
    await expect(preview.getByText('Custom connection saved')).toBeVisible();
    await page.evaluate(async () => {
        const { saveSettings } = await import('/script.js');
        await saveSettings();
    });
    await expect(page.getByText(/Settings changed in another tab/)).toBeVisible();
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.oai_settings.custom_model).toBe('new-model');
});

test('a failed save keeps the phone draft and retry preserves flat prompts and World Info', async ({
    page,
    server,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    server.changeSettings((settings: Settings) => {
        delete settings.oai_settings;
        delete settings.world_info_settings;
        Object.assign(settings, {
            main_api: 'textgenerationwebui',
            textgenerationwebui_settings: {
                type: 'koboldcpp',
                server_urls: { koboldcpp: 'http://localhost:1234' },
                koboldcpp_model: 'old',
            },
            main_prompt: 'Hello {{user}}',
            world_info_depth: 7,
            openai_max_tokens: 80,
            bias_presets: {},
        });
    });
    const file = path.join(server.userDir, 'settings.json');
    const previous = fs.readFileSync(file, 'utf8');
    await page.goto('/');
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('menuitem', { name: 'AI', exact: true }).click();
    await page.getByRole('button', { name: /Connection Custom/ }).click();
    const model = page.getByLabel('Model ID');
    await expect(page.getByLabel('Base URL')).toHaveValue('http://localhost:1234/v1');
    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 500 }), { times: 1 });
    const save = page.getByRole('button', { name: 'Save changes' });
    await save.click();
    await expect(page.getByRole('alert')).toContainText('Could not save');
    expect(fs.readFileSync(file, 'utf8')).toBe(previous);
    await expect(model).toHaveValue('old');
    await model.fill('');
    await save.click();
    await expect(page.getByText('Custom connection saved')).toBeVisible();
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved).toMatchObject({
        custom_model: '',
        main_prompt: 'Hello {{user}}',
        world_info_depth: 7,
        openai_max_tokens: 80,
    });
    expect(saved).not.toHaveProperty('bias_presets');
    expect(saved).not.toHaveProperty('oai_settings');
    expect(saved).not.toHaveProperty('world_info_settings');
});

test('OpenRouter sign-in returns to the default interface and saves one active key across reload', async ({
    page,
    server,
}) => {
    server.changeSettings((settings) => {
        settings.power_user.auto_connect = false;
        settings.oai_settings.chat_completion_source = 'openrouter';
    });
    const callback = server.url + '/callback/openrouter';
    let authorization = new URLSearchParams();
    let exchanges = 0;
    await page.route('https://openrouter.ai/**', (route) => route.abort());
    await page.route('https://openrouter.ai/auth?*', (route) => {
        authorization = new URL(route.request().url()).searchParams;
        return route.fulfill({ status: 302, headers: { location: callback + '?code=a%2Bb' } });
    });
    await page.route('https://openrouter.ai/api/v1/auth/keys', (route) => {
        exchanges++;
        return route.fulfill({ json: { key: 'example' } });
    });

    await page.goto('/#connections');
    await page.getByText('Advanced', { exact: true }).click();
    await page.getByLabel('Check on startup').check();
    await expect(page.getByText('Save or discard changes before signing in with OpenRouter.')).toBeVisible();
    await page.getByRole('button', { name: 'Discard changes' }).click();
    const exchange = page.waitForRequest('https://openrouter.ai/api/v1/auth/keys');
    const saved = page.waitForResponse('**/api/secrets/write');
    await page.getByRole('button', { name: 'Sign in with OpenRouter' }).click();
    const request = await exchange;
    expect(request.method()).toBe('POST');
    const body = request.postDataJSON();
    expect(body).toMatchObject({ code: 'a+b', code_challenge_method: 'S256', code_verifier: expect.any(String) });
    expect(authorization.get('callback_url')).toBe(callback);
    expect(authorization.get('code_challenge_method')).toBe('S256');
    expect(authorization.get('code_challenge')).toBe(
        createHash('sha256').update(body.code_verifier).digest('base64url'),
    );
    expect((await saved).ok()).toBe(true);
    await expect(page).toHaveURL((url) => url.pathname === '/' && !url.search);
    const restored = page.waitForResponse('**/api/settings/get');
    await page.reload();
    expect((await restored).ok()).toBe(true);
    expect(exchanges).toBe(1);
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'secrets.json'), 'utf8'))).toMatchObject({
        api_key_openrouter: [{ active: true, value: 'example' }],
    });
});

test('a saved /next address keeps its query and opens the requested drawer', async ({ page }) => {
    await page.goto('/next?no-css#lorebooks');
    await expect(page).toHaveURL('/?no-css#lorebooks');
    await expect(page.getByRole('dialog', { name: 'Lorebooks' })).toBeVisible();
});

test('manual and automatic login return to the requested interface and extend the session on GET', async ({ page }) => {
    const dataRoot = createDataRoot();
    const server = await startServer({ dataRoot, env: { SILLYTAVERN_ENABLEUSERACCOUNTS: 'true' } });
    try {
        await page.goto(server.url + '/?noauto=true&x=a%2Bb&x=c#about');
        await expect(page).toHaveURL(server.url + '/login?noauto=true&x=a%2Bb&x=c#about');
        await expect(page.getByRole('heading', { name: 'Choose an account' })).toBeVisible();
        await page.getByRole('button', { name: /default-user/ }).click();
        await expect(page.getByLabel('Persona name')).toHaveValue('User');
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await expect(page.getByRole('dialog')).toBeVisible();
        const version = await (await page.request.get(server.url + '/version')).json();
        await expect(page.getByRole('dialog')).toContainText(version.pkgVersion);
        await expect(page).toHaveURL(server.url + '/?x=a%2Bb&x=c#about');

        await page.getByRole('button', { name: 'Settings', exact: true }).click();
        page.once('dialog', (dialog) => dialog.accept());
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await expect(page.getByRole('heading', { name: 'Choose an account' })).toBeVisible();
        await expect(page).toHaveURL(server.url + '/login?x=a%2Bb&x=c&noauto=true');
        await page.route('https://openrouter.ai/**', (route) => route.abort());
        const query = 'code=a%2Bb&state=one?two';
        const callback = server.url + '/callback/openrouter?' + query;
        const redirect = page.waitForResponse(callback);
        const response = await page.goto(callback);
        const params = new URLSearchParams({ source: 'openrouter', query });
        expect((await redirect).status()).toBe(307);
        expect((await redirect).headers().location).toBe('/?' + params);
        expect(response?.url()).toBe(server.url + '/?' + params);
        await expect(page).toHaveURL(server.url + '/');
        await expect(page.getByRole('heading', { name: 'Welcome to the tavern' })).toBeVisible();
        expect(await response?.headerValue('set-cookie')).toBeTruthy();
        const head = await page.request.head(server.url + '/');
        expect(head.headers()['set-cookie']).toBeUndefined();

        await page.context().clearCookies();
        await page.goto(server.url + '/old?noauto=true&x=a%2Bb');
        await expect(page).toHaveURL(server.url + '/old/login?noauto=true&x=a%2Bb');
        await page.locator('#userList .userHandle').filter({ hasText: 'default-user' }).click();
        await page.waitForURL(server.url + '/old?x=a%2Bb');
        await waitForApp(page);
    } finally {
        await server.stop();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});

test('a session lost while the page was cached offers a reload and keeps unsaved text', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'About' })).toBeVisible();
    const restore = () =>
        page.evaluate(() => {
            window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
        });
    const ping = page.waitForResponse('**/api/ping?extend=1');
    await restore();
    expect((await ping).status()).toBe(204);

    await page.evaluate(() => {
        document.body.appendChild(document.createElement('textarea')).value = 'unsent';
    });
    await page.context().clearCookies();
    await restore();
    await expect(page.getByText('Your session has changed.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveValue('unsent');
});

test('only hashed Svelte assets are immutable and missing chunks return 404', async ({ page, request }) => {
    await page.goto('/');
    const script = (await page.locator('script[type="module"]').getAttribute('src')) ?? '';
    expect(script).toMatch(/^\/_app\/ui\/assets\/.+\.js$/);
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', /^\/_app\/ui\/assets\/oni-.+\.svg$/);
    const manifest = '/_app/ui/manifest.webmanifest';
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', manifest);
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/_app/ui/icon-192.png');
    expect(await (await request.get(manifest)).json()).toMatchObject({
        name: 'OniTavern',
        start_url: '/',
        scope: '/',
        icons: [{ src: 'icon-192.png' }, { src: 'icon-512.png' }],
    });
    for (const path of ['/', script, manifest, '/_app/ui/icon-192.png', '/_app/ui/icon-512.png']) {
        const response = await request.get(path, { headers: { 'accept-encoding': 'identity' } });
        expect(response.status()).toBe(200);
        const headers = response.headers();
        expect(headers['cache-control']).toBe(path === script ? 'public, max-age=31536000, immutable' : 'no-cache');
        const head = await request.head(path, { headers: { 'accept-encoding': 'identity' } });
        expect(head.headers().etag).toBe(headers.etag);
        expect(Number(head.headers()['content-length'])).toBe((await response.body()).length);
        const cached = await request.get(path, { headers: { 'if-none-match': headers.etag } });
        expect(cached.status()).toBe(304);
    }
    expect((await request.get('/_app/ui/assets/missing.js')).status()).toBe(404);
    expect((await request.get('/_app/ui/index.html')).status()).toBe(404);
});

test('a stale build offers a reload without discarding in-progress work', async ({ page }) => {
    await page.route('**/_app/ui/assets/*.js', (route) => route.fulfill({ status: 404 }), { times: 1 });
    await page.goto('/#about');
    await page.getByRole('button', { name: 'Reload this page' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => {
        document.body.appendChild(document.createElement('textarea')).value = 'unsent';
        window.dispatchEvent(new Event('vite:preloadError', { cancelable: true }));
    });
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect(page.getByRole('textbox')).toHaveValue('unsent');
});
