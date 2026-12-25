import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../util/e2e-fixtures.ts';

test('first run retries the persona save and opens Characters only after the AI setup is saved', async ({
    page,
    server,
    mock,
}) => {
    server.changeSettings((settings) => {
        settings.firstRun = true;
        settings.power_user.persona_descriptions = { 'other.png': { description: 'Keep this' } };
    });
    const read = () => JSON.parse(readFileSync(join(server.userDir, 'settings.json'), 'utf8'));
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/next');
    const persona = page.getByLabel('Persona name');
    await persona.fill('  ');
    const setup = button('Set up AI');
    await expect(setup).toBeDisabled();
    await persona.fill('Élodie');
    await page.route('**/api/settings/save', (route) => route.fulfill({ status: 503 }), { times: 1 });
    await setup.click();
    await expect(page.getByRole('alert')).toContainText('Could not save your name');
    await expect(persona).toHaveValue('Élodie');
    expect(read().firstRun).toBe(true);
    await setup.click();
    await expect(page.getByRole('heading', { name: 'Connect AI' })).toBeVisible();
    expect(read()).toMatchObject({
        firstRun: false,
        username: 'Élodie',
        power_user: {
            personas: { 'user-default.png': 'Élodie' },
            persona_descriptions: {
                'user-default.png': { description: '', position: 0 },
                'other.png': { description: 'Keep this' },
            },
        },
    });
    await page.getByRole('button', { name: /^Provider / }).click();
    await button('Custom').click();
    await page.getByLabel('Base URL').fill(mock.url);
    await page.getByLabel('Model ID').fill('local-model');
    await button('Save and continue').click();
    await expect(page.getByRole('dialog', { name: 'Characters', exact: true })).toBeVisible();
    expect(read().oai_settings.custom_model).toBe('local-model');
    await page.reload();
    await expect(page.getByRole('dialog', { name: 'Characters', exact: true })).toBeVisible();
    expect(mock.generations).toHaveLength(0);
});
