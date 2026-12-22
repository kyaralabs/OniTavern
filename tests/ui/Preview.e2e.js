import fs from 'node:fs';
import { test, expect } from '../util/e2e-fixtures.js';
import { createDataRoot, startServer } from '../util/test-server.js';

test('manual and automatic login return to the requested interface and extend the session on GET', async ({ page }) => {
    const dataRoot = createDataRoot();
    const server = await startServer({ dataRoot, env: { SILLYTAVERN_ENABLEUSERACCOUNTS: 'true' } });
    try {
        await page.goto(server.url + '/next?noauto=true&x=a%2Bb&x=c#about');
        await page.locator('#userList .userSelect').click();
        await expect(page.getByRole('dialog')).toBeVisible();
        const version = await (await page.request.get(server.url + '/version')).json();
        await expect(page.getByRole('dialog')).toContainText(version.pkgVersion);
        await expect(page).toHaveURL(server.url + '/next?x=a%2Bb&x=c#about');

        await page.context().clearCookies();
        const query = 'code=a%2Bb&state=one?two';
        const response = await page.goto(server.url + '/next/callback/openrouter?' + query);
        const params = new URLSearchParams({ source: 'openrouter', query });
        await expect(page).toHaveURL(server.url + '/next?' + params);
        await expect(page.getByRole('heading', { name: 'Welcome to the tavern' })).toBeVisible();
        expect(await response.headerValue('set-cookie')).toBeTruthy();
        const head = await page.request.head(server.url + '/next');
        expect(head.headers()['set-cookie']).toBeUndefined();
    } finally {
        await server.stop();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});

test('a session lost while the preview was cached offers a reload and keeps unsaved text', async ({ page }) => {
    await page.goto('/next');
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

test('only hashed preview assets are immutable and missing chunks return 404', async ({ page, request }) => {
    await page.goto('/next');
    const script = await page.locator('script[type="module"]').getAttribute('src');
    expect(script).toMatch(/^\/_app\/ui\/assets\/.+\.js$/);
    for (const path of ['/next', script, '/_app/ui/manifest.webmanifest', '/_app/ui/icon-192.png']) {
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

test('a stale preview offers a reload without discarding in-progress work', async ({ page }) => {
    await page.route('**/_app/ui/assets/*.js', (route) => route.fulfill({ status: 404 }), { times: 1 });
    await page.goto('/next#about');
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
