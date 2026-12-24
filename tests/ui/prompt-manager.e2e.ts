import fs from 'node:fs';
import path from 'node:path';
import { connectToMock } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('Prompt Manager stages legacy edits and replaces only the active order on import', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const inactive = { character_id: 100000, order: [{ identifier: 'main', enabled: false }], future: true };
    const custom = {
        identifier: 'story',
        name: 'Story',
        content: 'Old',
        role: 'user',
        system_prompt: false,
        marker: false,
        keep: [7],
    };
    const order = [
        { identifier: 'main', enabled: true },
        { identifier: 'story', enabled: true },
    ];
    server.changeSettings(({ oai_settings }) => {
        oai_settings.main_prompt = 'Original text';
        oai_settings.prompts = [{ ...custom, injection_trigger: ['swipe'], injection_position: 1, injection_depth: 2 }];
        oai_settings.prompt_order = [
            inactive,
            { character_id: '100001', order: [...order, { identifier: 'chatHistory', enabled: true }], future: 0 },
        ];
    });
    const read = (): unknown => JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    const original = read();
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto('/next#connections');
    const ai = page.getByRole('dialog', { name: 'AI' });
    const button = (name: string) => ai.getByRole('button', { name, exact: true });
    await ai.getByText('Advanced', { exact: true }).click();
    await expect(ai.getByRole('spinbutton', { name: 'Top P' })).toBeHidden();
    await button('Prompt Manager').click();
    await button('Edit Main Prompt').click();
    const text = ai.getByLabel('Content', { exact: true });
    await expect(text).toHaveValue('Original text');
    await text.fill('Use {{char}}.');
    await ai.getByLabel('Prevent card overrides').check();
    await button('Done').click();
    await ai.getByText('Import, export and reset').click();
    page.once('dialog', (dialog) => dialog.accept());
    const prompts = [{ ...custom, content: 'Imported', keep: undefined, extra: 1 }];
    await ai.locator('input[type=file]').setInputFiles({
        name: 'chat-prompts.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ version: 1, type: 'character', data: { prompts, prompt_order: order } })),
    });
    await expect(button('Inspect Chat History')).toHaveCount(0);
    await button('Edit Story').click();
    await expect(text).toHaveValue('Imported');
    await expect(ai.getByLabel('Placement')).toHaveValue('0');
    await ai.getByLabel('Placement').selectOption({ label: 'In chat' });
    await ai.getByLabel('Depth').fill('0');
    await ai.getByText(/^Triggers ·/).click();
    await ai.getByRole('checkbox', { name: 'Continue' }).check();
    await button('Close').click();
    expect(read()).toEqual(original);
    await page.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name: 'AI', exact: true }).click();
    await expect(ai.getByLabel('Depth')).toHaveValue('0');
    await button('Done').click();
    await button('Save prompts').click();
    await expect(ai.getByText('Prompts saved.')).toBeVisible();
    const story = {
        ...custom,
        content: 'Imported',
        extra: 1,
        injection_trigger: ['continue'],
        injection_position: 1,
        injection_depth: 0,
        injection_order: 100,
    };
    expect(read()).toMatchObject({
        oai_settings: {
            prompts: expect.arrayContaining([
                story,
                expect.objectContaining({ identifier: 'main', content: 'Use {{char}}.', forbid_overrides: true }),
            ]),
            prompt_order: [inactive, { character_id: '100001', order, future: 0 }],
        },
    });
    expect(read()).not.toHaveProperty('oai_settings.main_prompt');
    await ai.getByText('Import, export and reset').click();
    const download = page.waitForEvent('download');
    await button('Export listed prompts').click();
    const file = await (await download).path();
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({
        version: 1,
        type: 'character',
        data: { prompts: [story], prompt_order: order },
    });
});
