import fs from 'node:fs';
import path from 'node:path';
import { connectToMock } from '../util/chat-steps.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

function read(file: string): unknown {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

test('a writing preset can keep the connection and survive file edits without losing unknown fields', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const file = (name: string) => path.join(server.userDir, 'OpenAI Settings', name + '.json');
    const future = { fields: [0, false, 'Zoë'] };
    const preset = { chat_completion_source: 'openai', custom_model: 'other', openai_max_tokens: 321, future };
    fs.writeFileSync(file('Harbour'), JSON.stringify(preset));
    server.changeSettings((settings) => {
        settings.oai_settings.unrelated = future;
        settings.oai_settings.deepseek_model = 'deepseek-chat';
    });

    const ai = page.getByRole('dialog', { name: 'AI' });
    const manager = ai.getByRole('button', { name: /^Writing preset / });
    const button = (name: string) => ai.getByRole('button', { name, exact: true });
    const limit = ai.getByRole('spinbutton', { name: /Reply limit/ });
    const checkSettings = (name: string, tokens: number) =>
        expect
            .poll(() => read(path.join(server.userDir, 'settings.json')))
            .toMatchObject({
                oai_settings: {
                    chat_completion_source: 'custom',
                    custom_model: 'journey-model',
                    custom_url: mock.url,
                    bind_preset_to_connection: false,
                    preset_settings_openai: name,
                    openai_max_tokens: tokens,
                    unrelated: future,
                    deepseek_model: 'deepseek-chat',
                },
            });

    await page.goto('/#connections');
    await manager.click();
    await ai.getByRole('combobox', { name: 'Writing preset' }).selectOption({ label: 'Harbour' });
    await ai.getByLabel('Use the connection saved in the preset').uncheck();
    await button('Apply preset').click();
    await expect(page.getByText('Preset applied.', { exact: true })).toBeVisible();
    await checkSettings('Harbour', 321);

    await page.reload();
    await expect(manager).toContainText('Harbour');
    await expect(limit).toHaveValue('321');
    await limit.fill('765');
    await button('Save changes').click();
    await checkSettings('Harbour', 765);
    expect(read(file('Harbour'))).toEqual(preset);

    await manager.click();
    page.once('dialog', (dialog) => dialog.accept());
    await button('Update preset').click();
    const updated = { openai_max_tokens: 765, future };
    await expect.poll(() => read(file('Harbour'))).toMatchObject(updated);
    page.once('dialog', (dialog) => dialog.accept('Copy'));
    await button('Save as').click();
    await checkSettings('Copy', 765);
    expect(read(file('Copy'))).toMatchObject(updated);
    page.once('dialog', (dialog) => dialog.accept('Beacon'));
    await button('Rename').click();
    await checkSettings('Beacon', 765);
    await expect.poll(() => fs.existsSync(file('Copy'))).toBe(false);
    expect(read(file('Beacon'))).toMatchObject(updated);
    page.once('dialog', (dialog) => dialog.accept());
    await button('Delete').click();
    await checkSettings('', 765);
    await expect.poll(() => fs.existsSync(file('Beacon'))).toBe(false);
    expect(read(file('Harbour'))).toMatchObject(updated);
});

test('a reasoning template keeps validated custom stop strings across reload', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    const markers = { prefix: '[[', suffix: ']]', separator: ' ' };
    server.changeSettings((settings) => {
        settings.power_user.reasoning = markers;
    });
    await page.goto('/#connections');
    const ai = page.getByRole('dialog', { name: 'AI' });
    const advanced = ai.getByText('Advanced', { exact: true });
    await advanced.click();
    const stops = ai.getByRole('textbox', { name: /^Stop strings/ });
    const openStops = ai.getByText('Stop strings', { exact: true });
    const openReasoning = ai.locator('summary').filter({ hasText: /^Reasoning/ });
    await expect(stops).toBeHidden();
    await openStops.click();
    const save = ai.getByRole('button', { name: 'Save changes' });
    await stops.fill('["END", 1]');
    await save.click();
    await expect(ai.getByRole('alert')).toContainText('JSON array of strings');
    const valid = '["END", "{{user}}:"]';
    await stops.fill(valid);
    await save.click();
    await expect(ai.getByText('Writing settings saved')).toBeVisible();
    await openReasoning.click();
    await ai.getByRole('button', { name: /^Reasoning templates/ }).click();
    await ai
        .getByRole('combobox', { name: 'Reasoning template', exact: true })
        .selectOption({ label: 'OpenAI Harmony' });
    await ai.getByRole('button', { name: 'Apply template' }).click();
    await expect
        .poll(() => read(path.join(server.userDir, 'settings.json')))
        .toMatchObject({
            power_user: { custom_stopping_strings: valid, reasoning: { name: 'OpenAI Harmony' } },
        });

    expect(read(path.join(server.userDir, 'reasoning', '[Migrated] Custom.json'))).toMatchObject(markers);
    await page.reload();
    await advanced.click();
    await openStops.click();
    await expect(stops).toHaveValue(valid);
    await openReasoning.click();
    await expect(ai.getByLabel('Prefix', { exact: true })).toHaveValue(
        '<|start|>assistant<|channel|>analysis<|message|>',
    );
});

test('a shared preset omits connection fields without changing the imported file', async ({ page, server, mock }) => {
    connectToMock(server, mock);
    await page.goto('/#connections');
    const ai = page.getByRole('dialog', { name: 'AI' });
    await ai.getByRole('button', { name: /^Writing preset / }).click();
    const writing = { temperature: '0.45', n: '2', openai_max_tokens: '713', extensions: { extra: 'kept' } };
    const preset = {
        ...writing,
        chat_completion_source: 'openrouter',
        openrouter_model: 'other',
        openrouter_sort_models: 'context_length',
        additional_parameters: { openrouter: { include_headers: 'X-Test: demo' } },
        proxy_password: 'sample',
    };
    page.once('dialog', (dialog) => dialog.accept());
    await ai.locator('input[type=file]').setInputFiles({
        name: 'Shared.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(preset)),
    });
    await expect(ai.getByRole('combobox', { name: 'Writing preset' })).toHaveValue('Shared');
    const file = page.waitForEvent('download');
    await ai.getByRole('button', { name: 'Export', exact: true }).click();
    expect(read(await (await file).path())).toEqual(writing);
    expect(read(path.join(server.userDir, 'OpenAI Settings', 'Shared.json'))).toEqual(preset);
    await ai.getByRole('button', { name: 'Apply preset' }).click();
    await expect
        .poll(() => read(path.join(server.userDir, 'settings.json')))
        .toMatchObject({
            oai_settings: {
                chat_completion_source: 'openrouter',
                openrouter_model: 'other',
                sort_models: 'context_length',
                temp_openai: 0.45,
                n: 2,
                openai_max_tokens: 713,
            },
        });
});
