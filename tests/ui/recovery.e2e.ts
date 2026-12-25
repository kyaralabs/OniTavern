import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';
import { createDataRoot, startServer } from '../util/test-server.ts';

test('discreet sign-in can cancel recovery and sign in with a new password on a phone', async ({ page }) => {
    const dataRoot = createDataRoot();
    const server = await startServer({
        dataRoot,
        env: { SILLYTAVERN_ENABLEUSERACCOUNTS: 'true', SILLYTAVERN_ENABLEDISCREETLOGIN: 'true' },
    });
    try {
        const file = path.join(dataRoot, 'default-user', 'settings.json');
        fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), firstRun: false }));
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(server.url + '/next/login?noauto=true');
        await expect(page).toHaveURL(server.url + '/login?noauto=true');
        const handle = page.getByLabel('User handle');
        const forgot = page.getByRole('button', { name: 'Forgot password?' });
        const code = page.getByLabel('Recovery code');
        await handle.fill('default-user');
        await forgot.click();
        await code.fill('123');
        await page.getByRole('button', { name: 'Cancel' }).click();
        await expect(handle).toHaveValue('default-user');

        await forgot.click();
        await expect(code).toHaveValue('');
        // The second request replaces the first code. Console output can arrive after the response.
        const codes = () => [...server.readOutput().matchAll(/recovery code is: (\d{6})/g)];
        await expect.poll(codes).toHaveLength(2);
        await code.fill(codes()[1][1]);
        const password = page.getByLabel('New password');
        await password.fill('new password');
        const login = page.waitForResponse('**/api/users/login');
        await password.press('Enter');
        expect((await login).ok()).toBe(true);
        await expect(page).toHaveURL(server.url + '/');
    } finally {
        await server.stop();
        fs.rmSync(dataRoot, { recursive: true, force: true });
    }
});
