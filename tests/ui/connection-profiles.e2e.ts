import fs from 'node:fs';
import path from 'node:path';
import { connectToMock } from '../util/chat-steps.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

const savedKeys = [
    { id: 'one', label: 'Personal', value: 'sample-1', active: true },
    { id: 'two', label: 'Work', value: 'sample-2', active: false },
];

test('profiles distinguish saved empty values from exclusions and keep the current preset edits and unrelated data', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const future = { extra: [true, 0, '😀'] };
    const away = {
        id: 'away',
        name: 'Away',
        mode: 'cc',
        api: 'openrouter',
        model: 'OR_Website',
        'openrouter-providers': '[]',
        'additional-parameters': '',
        'secret-id': 'two',
        'stop-strings': '',
        'start-reply-with': 'Prefix ',
        'prompt-post-processing': 'none',
        preset: 'Default',
        exclude: ['future-field'],
        future,
    };
    const old = { id: 'old', name: 'Retired', api: 'cometapi', exclude: ['api'], model: 'unavailable' };
    server.changeSettings(({ oai_settings, extension_settings, power_user }) => {
        extension_settings.connectionManager = { profiles: [away, old], future };
        power_user.auto_connect = false;
        power_user.custom_stopping_strings = '["STOP"]';
        Object.assign(oai_settings, {
            preset_settings_openai: 'Default',
            openai_max_tokens: 1234,
            custom_include_body: 'user: {{user}}',
            custom_prompt_post_processing: 'merge',
            openrouter_providers: ['Novita'],
            additional_parameters: { openrouter: { include_body: 'old: true', future } },
        });
    });
    const keys = path.join(server.userDir, 'secrets.json');
    fs.writeFileSync(keys, JSON.stringify({ api_key_openrouter: savedKeys }));
    const saved = (): unknown => JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    const ai = page.getByRole('dialog', { name: 'AI' });
    const button = (name: string) => ai.getByRole('button', { name, exact: true });
    const select = ai.getByLabel('Connection profile', { exact: true });
    await page.goto('/#connections');
    await ai.getByRole('button', { name: /^Connection / }).click();
    await ai.getByRole('button', { name: /^Profiles / }).click();
    await select.selectOption('old');
    await button('Use profile').click();
    await expect(ai.getByRole('alert')).toContainText('no longer available');
    await button('New profile').click();
    await ai.getByLabel('Profile name').fill('Home');
    await ai.getByText('Included settings').click();
    await ai.getByRole('checkbox', { name: /^Reply prefix/ }).uncheck();
    await button('Create profile').click();
    await expect(ai.getByText('Profile created')).toBeVisible();
    const id = await select.inputValue();
    const home = {
        id,
        name: 'Home',
        mode: 'cc',
        api: 'custom',
        model: 'journey-model',
        'api-url': mock.url,
        'stop-strings': '["STOP"]',
        exclude: ['start-reply-with'],
        'additional-parameters': JSON.stringify({
            include_body: 'user: {{user}}',
            exclude_body: '',
            include_headers: '',
        }),
    };
    expect(saved()).toMatchObject({
        extension_settings: { connectionManager: { profiles: [away, old, home], selectedProfile: id, future } },
    });

    await select.selectOption('away');
    await expect(ai.getByText('Work', { exact: true })).toBeVisible();
    await button('Use profile').click();
    await expect(button('Reload profile')).toBeVisible();
    expect(saved()).toMatchObject({
        oai_settings: {
            chat_completion_source: 'openrouter',
            openrouter_model: 'OR_Website',
            openrouter_providers: [],
            openai_max_tokens: 1234,
            custom_prompt_post_processing: '',
            additional_parameters: { openrouter: { future } },
        },
        power_user: { custom_stopping_strings: '[]', user_prompt_bias: 'Prefix ' },
    });
    expect(JSON.parse(fs.readFileSync(keys, 'utf8')).api_key_openrouter).toMatchObject([
        { active: false },
        { active: true },
    ]);
    await button('Edit').click();
    await ai.getByLabel('Profile name').fill('Office');
    await button('Save profile').click();
    await expect(ai.getByText('Profile saved')).toBeVisible();
    const office = { ...away, name: 'Office' };
    await select.selectOption(id);
    await button('Use profile').click();
    await expect(button('Reload profile')).toBeVisible();
    expect(saved()).toMatchObject({
        oai_settings: {
            chat_completion_source: 'custom',
            custom_prompt_post_processing: 'merge',
            openai_max_tokens: 1234,
        },
        power_user: { custom_stopping_strings: '["STOP"]', user_prompt_bias: 'Prefix ' },
        extension_settings: { connectionManager: { profiles: [office, old, home], selectedProfile: id } },
    });
    await button('Edit').click();
    page.once('dialog', (dialog) => dialog.accept());
    await button('Delete profile').click();
    await expect(ai.getByText('Profile deleted')).toBeVisible();
    expect(saved()).toMatchObject({
        extension_settings: { connectionManager: { profiles: [office, old], selectedProfile: null, future } },
    });
});

for (const rotate of [true, false]) {
    const failure = rotate ? 'a partial key change' : 'losing the settings reply';
    const model = rotate ? 'journey-model' : 'work-model';
    const profile = { name: 'Work', id: 'work', model: 'work-model', 'secret-id': rotate ? 'two' : undefined };

    test('a profile needs a reload after ' + failure, async ({ page, server, mock }) => {
        connectToMock(server, mock);
        const keys = path.join(server.userDir, 'secrets.json');
        fs.writeFileSync(keys, JSON.stringify({ api_key_custom: savedKeys }));
        server.changeSettings(({ extension_settings, power_user }) => {
            power_user.auto_connect = false;
            extension_settings.connectionManager = { profiles: [profile] };
        });
        await page.goto('/#connections');
        const ai = page.getByRole('dialog', { name: 'AI' });
        await ai.getByRole('button', { name: /^Connection / }).click();
        await ai.getByRole('button', { name: /^Profiles / }).click();
        await ai.getByLabel('Connection profile', { exact: true }).selectOption('work');
        await page.route(
            '**/api/settings/save',
            async (route) => {
                if (!rotate) await route.fetch();
                await route.abort();
            },
            { times: 1 },
        );
        const apply = ai.getByRole('button', { name: 'Use profile' });
        await apply.click();
        await expect(ai.getByRole('alert')).toBeVisible();
        expect(JSON.parse(fs.readFileSync(keys, 'utf8')).api_key_custom[1].active).toBe(rotate);
        await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
        await expect(apply).toBeDisabled();
        await ai.getByRole('button', { name: 'Reload settings' }).click();
        await ai.getByRole('button', { name: 'Connection', exact: true }).click();
        await expect(ai.getByLabel('Model ID')).toHaveValue(model);
    });
}

test('a saved CometAPI connection stays offline until the user chooses Custom', async ({ page, server }) => {
    const saved = {
        cometapi_model: 'old-model',
        additional_parameters: { cometapi: { include_body: 'old: true' } },
        custom_url: 'https://custom.invalid/v1',
        custom_model: 'local',
    };
    server.changeSettings((s) => {
        s.power_user.auto_connect = true;
        Object.assign(s.oai_settings, saved, { chat_completion_source: 'cometapi' });
    });
    const keys = {
        api_key_cometapi: [{ id: 'old-id', value: 'old-key', label: 'Old', active: true }],
        api_key_custom: [{ id: 'custom-id', value: 'custom-key', label: 'Custom', active: true }],
    };
    const secrets = path.join(server.userDir, 'secrets.json');
    fs.writeFileSync(secrets, JSON.stringify(keys));
    const requests: string[] = [];
    await page.route('**/api/backends/chat-completions/**', (route) => {
        requests.push(route.request().url());
        return route.fulfill({ json: { data: [] } });
    });
    await page.goto('/#connections');
    await expect(page.getByText(/CometAPI was removed/)).toBeVisible();
    await expect(page.getByLabel('Base URL')).toHaveValue(saved.custom_url);
    await expect(page.getByLabel('Model ID')).toHaveValue(saved.custom_model);
    await page.getByRole('button', { name: 'Save and use Custom' }).click();
    await expect(page.getByText('Custom connection saved')).toBeVisible();
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.oai_settings).toMatchObject({ ...saved, chat_completion_source: 'custom' });
    expect(JSON.parse(fs.readFileSync(secrets, 'utf8'))).toEqual(keys);
    expect(requests).toEqual([]);
});
