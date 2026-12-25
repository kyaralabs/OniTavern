import fs from 'node:fs';
import path from 'node:path';
import { read, write } from '../../src/character-card-parser.ts';
import type { TavernCardV2 } from '../../src/types/spec-v2.ts';
import golden from '../fixtures/golden-data/default-user/settings.json' with { type: 'json' };
import { connectToMock, SERAPHINA } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('a connection profile applies regex to the new writing preset and the open character', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    const makeScript = (id: string, disabled: boolean) => ({ ...golden.extension_settings.regex[0], id, disabled });
    const global = makeScript('global', true);
    const second = makeScript('second', false);
    const unreadable = { ...makeScript('unknown', false), minDepth: 'invalid' };
    const scoped = makeScript('card', true);
    const preset = makeScript('writing', false);
    const profile = { id: 'local', name: 'Local', mode: 'cc', preset: 'Harbour', 'regex-preset': 'filters' };
    const filters = {
        id: 'filters',
        name: 'Filters',
        global: [{ id: global.id }],
        scoped: [{ id: scoped.id }],
        preset: [],
        isSelected: false,
    };
    server.changeSettings(({ extension_settings }) => {
        extension_settings.connectionManager = { profiles: [profile] };
        extension_settings.regex = [global, null, second];
        extension_settings.regex_presets = [filters];
    });
    const file = path.join(server.userDir, 'OpenAI Settings', 'Harbour.json');
    const writing = { openai_max_tokens: 321, extensions: { future: true, regex_scripts: [unreadable, preset] } };
    fs.writeFileSync(file, JSON.stringify(writing));
    const avatar = SERAPHINA.chatFolder + '.png';
    const card = path.join(server.userDir, 'characters', avatar);
    const png = fs.readFileSync(card);
    const original: TavernCardV2 = JSON.parse(read(png));
    original.data.extensions.regex_scripts = [scoped, unreadable];
    fs.writeFileSync(card, write(png, JSON.stringify(original)));
    const folder = path.join(server.userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
        path.join(folder, 'Pier.jsonl'),
        '{"chat_metadata":{"integrity":"original"}}\n{"name":"Seraphina","mes":"Welcome!"}',
    );

    await page.goto('/next#connections?file=Pier&avatar=' + avatar);
    await expect(page.getByText('Welcome!', { exact: true })).toBeVisible();
    const ai = page.getByRole('dialog', { name: 'AI' });
    await ai.getByRole('button', { name: /^Connection / }).click();
    await ai.getByRole('button', { name: /^Profiles / }).click();
    await ai.getByLabel('Connection profile', { exact: true }).selectOption(profile.id);
    await ai.getByRole('button', { name: 'Use profile', exact: true }).click();
    await expect(page.getByText(/Profile applied/)).toBeVisible();

    const extensions = { future: true, regex_scripts: [unreadable, { ...preset, disabled: true }] };
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ ...writing, extensions });
    expect(JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'))).toMatchObject({
        oai_settings: { preset_settings_openai: 'Harbour', openai_max_tokens: 321, extensions },
        extension_settings: {
            regex: [{ ...second, disabled: true }, null, { ...global, disabled: false }],
            regex_presets: [{ ...filters, isSelected: true }],
        },
    });
    expect(JSON.parse(read(fs.readFileSync(card))).data).toEqual({
        ...original.data,
        extensions: { ...original.data.extensions, regex_scripts: [{ ...scoped, disabled: false }, unreadable] },
    });
});
