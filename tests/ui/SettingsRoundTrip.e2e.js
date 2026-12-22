import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.js';

test('a queued save cannot overwrite a restored snapshot before reload', async ({ page, server }) => {
    const snapshot = 'settings_default-user_20251231-235900.json';
    fs.writeFileSync(path.join(server.userDir, 'backups', snapshot), JSON.stringify({ username: 'Snapshot' }));
    await openApp(page);
    await page.evaluate(async (name) => {
        const { getRequestHeaders, saveSettings } = await import('/script.js');
        const { writeSettings } = await import('/scripts/browser-settings.js');
        await Promise.all([
            writeSettings('/api/settings/restore-snapshot', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ name }),
            }),
            saveSettings(),
        ]);
    }, snapshot);
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8')).username).toBe('Snapshot');
});

test('migrating and updating a legacy preset keeps sampling values and extra fields', async ({ page, server }) => {
    const file = path.join(server.userDir, 'OpenAI Settings/Legacy 1.9.json');
    fs.copyFileSync('tests/fixtures/golden-data/default-user/OpenAI Settings/Legacy 1.9.json', file);
    const original = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { main_prompt, nsfw_prompt, jailbreak_prompt, ...otherFields } = original;

    await openApp(page);
    const migrated = page.waitForResponse((response) => response.url().endsWith('/api/presets/save') && response.ok());
    await page.evaluate(async () => {
        const { openai_setting_names } = await import('/scripts/openai.js');
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('openai').selectPreset(String(openai_setting_names['Legacy 1.9']));
    });
    await migrated;
    const preset = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(preset).toMatchObject(otherFields);
    expect(preset.prompts.map((prompt) => prompt.content)).toEqual(
        expect.arrayContaining([main_prompt, nsfw_prompt, jailbreak_prompt]),
    );
    expect(preset).not.toHaveProperty('main_prompt');

    const updated = page.waitForResponse((response) => response.url().endsWith('/api/presets/save') && response.ok());
    await page.evaluate(() => {
        $('#temp_openai').val(0.5).trigger('input');
        $('#update_oai_preset').trigger('click');
    });
    await updated;
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved).toMatchObject({ ...otherFields, temperature: 0.5 });
    expect(saved).not.toHaveProperty('main_prompt');
});

test('saving over another preset keeps its extra fields and the edited prompt', async ({ page, server }) => {
    const folder = path.join(server.userDir, 'OpenAI Settings');
    for (const name of ['First', 'Second']) {
        fs.writeFileSync(
            path.join(folder, name + '.json'),
            JSON.stringify({ main_prompt: 'Old', extra: name, prompts: [{ identifier: 'custom', content: 'Keep' }] }),
        );
    }
    server.changeSettings((settings) => {
        settings.oai_settings.preset_settings_openai = 'First';
    });
    await openApp(page);
    const saved = () =>
        page.waitForResponse((response) => response.url().endsWith('/api/presets/save') && response.ok());
    const updated = saved();
    await page.evaluate(async () => {
        const { oai_settings } = await import('/scripts/openai.js');
        oai_settings.prompts.find((prompt) => prompt.identifier === 'main').content = 'Edited';
        $('#update_oai_preset').trigger('click');
    });
    await updated;
    await page.evaluate(() => {
        $('#new_oai_preset').trigger('click');
    });
    await page.locator('.popup-input:visible').fill('Second');
    const overwritten = saved();
    await page.locator('.popup-button-ok:visible').click();
    await overwritten;
    for (const name of ['First', 'Second']) {
        const preset = JSON.parse(fs.readFileSync(path.join(folder, name + '.json'), 'utf8'));
        expect(preset.extra).toBe(name);
        expect(preset).not.toHaveProperty('main_prompt');
        expect(preset.prompts).toContainEqual(expect.objectContaining({ identifier: 'main', content: 'Edited' }));
    }
});
