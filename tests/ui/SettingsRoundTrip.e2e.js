import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.js';

test('migrating and updating a legacy preset keeps its own sampling values and extra fields', async ({
    page,
    server,
}) => {
    const file = path.join(server.userDir, 'OpenAI Settings/Legacy 1.9.json');
    fs.copyFileSync('tests/fixtures/golden-data/default-user/OpenAI Settings/Legacy 1.9.json', file);
    const original = JSON.parse(fs.readFileSync(file, 'utf8'));
    const { main_prompt, nsfw_prompt, jailbreak_prompt, ...otherFields } = original;

    await openApp(page);
    const migrated = page.waitForResponse((response) => response.url().endsWith('/api/presets/save') && response.ok());
    await page.evaluate(async () => {
        const { getPresetApplicationPromise } = await import('/scripts/openai.js');
        $('#settings_preset_openai')
            .val(
                $('#settings_preset_openai option')
                    .filter((_, x) => x.textContent === 'Legacy 1.9')
                    .val(),
            )
            .trigger('change');
        await getPresetApplicationPromise();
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
