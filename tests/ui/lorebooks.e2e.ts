import fs from 'node:fs';
import path from 'node:path';
import extract from 'png-chunks-extract';
import PNGtext from 'png-chunk-text';
import encode from '../../src/png/encode.ts';
import { read as readCard } from '../../src/character-card-parser.ts';
import { expect, test } from '../util/e2e-fixtures.ts';

test('a lorebook edit keeps sparse entries, custom fields and the file in another tab', async ({ page, server }) => {
    const folder = path.join(server.userDir, 'worlds');
    const file = path.join(folder, 'Port.json');
    const entry = {
        uid: 4,
        comment: 'Pier',
        key: ['fog'],
        content: 'Empty.',
        extra: { private: 1 },
        characterFilter: [{ type: 'persona', name: 'missing.png', state: 'required' }],
    };
    const source = { custom: true, entries: { 4: entry, 7: { uid: 7, constant: true } } };
    await page.setViewportSize({ width: 320, height: 680 });
    await page.goto('/next#lorebooks');
    const drawer = page.getByRole('dialog', { name: 'Lorebooks' });
    const button = (name: string) => drawer.getByRole('button', { name, exact: true });
    await drawer.locator('input[type=file]').setInputFiles({
        name: 'Port.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(source)),
    });
    await button('Edit Pier').click();
    expect(fs.readFileSync(file, 'utf8')).toBe(JSON.stringify(source));
    await drawer.getByLabel('Keys', { exact: true }).fill('mist, /fog,rain/i');
    await drawer.getByText('Filters', { exact: true }).click();
    await drawer.getByLabel('Rule for missing.png').selectOption('excluded');
    await button('Save entry').click();
    await expect(button('Edit Pier')).toBeVisible();
    const expected = {
        ...entry,
        key: ['mist', '/fog,rain/i'],
        characterFilter: [{ ...entry.characterFilter[0], state: 'excluded' }],
    };
    expect(fs.readFileSync(file, 'utf8')).toBe(
        JSON.stringify({ ...source, entries: { ...source.entries, 4: expected } }, null, 4),
    );
    await button('Edit Pier').click();
    const content = drawer.getByLabel('Content', { exact: true });
    await content.fill('Do not lose this draft.');
    fs.writeFileSync(file, JSON.stringify(source));
    await button('Save entry').click();
    await expect(page.getByText(/This book changed elsewhere/)).toBeVisible();
    await expect(content).toHaveValue('Do not lose this draft.');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(source);
});

test('moving an entry writes the destination before removing the source', async ({ page, server }) => {
    const file = (name: string) => path.join(server.userDir, 'worlds', name + '.json');
    fs.writeFileSync(file('South'), JSON.stringify({ entries: { 0: { uid: 0, comment: 'Island', displayIndex: 3 } } }));
    await page.goto('/next#lorebooks');
    const drawer = page.getByRole('dialog', { name: 'Lorebooks' });
    const button = (name: string) => drawer.getByRole('button', { name, exact: true });
    page.once('dialog', (dialog) => dialog.accept('North'));
    await button('New book').click();
    await button('Add entry').click();
    await drawer.getByLabel('Name', { exact: true }).fill('The cove');
    await drawer.getByLabel('Content', { exact: true }).fill('A quiet port.');
    await button('Save entry').click();
    await button('Edit The cove').click();
    await drawer.getByText('Organize entry').click();
    await drawer.getByLabel('Another lorebook').selectOption('South');
    // Fail the destination first, then the source after the destination has been written.
    let writes = 0;
    await page.route('**/api/worldinfo/edit', (route) =>
        [1, 3].includes(++writes) ? route.fulfill({ status: 500 }) : route.continue(),
    );
    await button('Move').click();
    await expect(page.getByText(/Could not read or save/)).toBeVisible();
    const read = (name: string) => JSON.parse(fs.readFileSync(file(name), 'utf8')).entries;
    expect(read('North')[0].content).toBe('A quiet port.');
    await button('Move').click();
    await expect(button('Retry removal')).toBeVisible();
    expect(read('North')[0].content).toBe('A quiet port.');
    await button('Retry removal').click();
    await expect(button('Add entry')).toBeVisible();
    expect(read('North')).toEqual({});
    expect(Object.keys(read('South'))).toHaveLength(2);
    expect(read('South')).toMatchObject({
        0: { comment: 'Island' },
        1: { uid: 1, content: 'A quiet port.', displayIndex: 4 },
    });
});

test('activation changes preserve book links and only one scan limit stays active', async ({ page, server }) => {
    const world_info = { globalSelect: ['North'], extra: 'keep' };
    server.changeSettings(({ world_info_settings }) =>
        Object.assign(world_info_settings, { world_info, world_info_max_recursion_steps: 2 }),
    );
    await page.goto('/next#lorebooks');
    await page.getByRole('button', { name: 'Advanced activation' }).click();
    await page.getByText('Match keys', { exact: true }).click();
    await page.getByLabel('Edit keys one per line').check();
    await page.getByText('Additional scans', { exact: true }).click();
    await page.getByLabel('Minimum activations').fill('3');
    await expect(page.getByLabel('Maximum scans')).toHaveValue('0');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByRole('button', { name: 'New book' })).toBeVisible();
    const saved = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(saved.power_user.wi_key_input_plaintext).toBe(false);
    expect(saved.world_info_settings).toMatchObject({
        world_info,
        world_info_min_activations: 3,
        world_info_max_recursion_steps: 0,
    });
});

test('global selection and a rename follow every saved link, including the open chat writer', async ({
    page,
    server,
}) => {
    const file = (name: string) => path.join(server.userDir, 'worlds', name + '.json');
    const data = '{"custom":"spaces",  "entries":{}}\n';
    fs.writeFileSync(file('Lumen Atlas'), data);
    const card = path.join(server.userDir, 'characters', 'Mira.png');
    fs.copyFileSync(new URL('../fixtures/golden-data/default-user/characters/Mira.png', import.meta.url), card);
    const original = JSON.parse(readCard(fs.readFileSync(card)));
    // A V3 record can hide a V2 link from the ordinary card reader.
    function withV3(image: Buffer) {
        const chunks = extract(image);
        const v3 = JSON.stringify({ data: { extensions: { world: 'Another book' } } });
        chunks.splice(-1, 0, PNGtext.encode('ccv3', Buffer.from(v3).toString('base64')));
        return Buffer.from(encode(chunks));
    }
    const dual = path.join(server.userDir, 'characters', 'Dual.png');
    fs.writeFileSync(dual, withV3(fs.readFileSync(card)));
    const directory = path.join(server.userDir, 'chats', 'Mira');
    fs.mkdirSync(directory, { recursive: true });
    const chat = path.join(directory, 'Lighthouse.jsonl');
    const header = { chat_metadata: { integrity: 'first', world_info: 'Lumen Atlas' } };
    fs.writeFileSync(chat, JSON.stringify(header) + '\n{"name":"Mira","mes":"Welcome."}');
    server.changeSettings(({ world_info_settings, power_user }) => {
        world_info_settings.world_info = {
            globalSelect: ['Missing'],
            charLore: [{ name: 'Other', extraBooks: ['North', 'Lumen Atlas'], custom: 1 }],
        };
        power_user.persona_description_lorebook = 'Lumen Atlas';
        power_user.persona_descriptions = {
            'user-default.png': { lorebook: 'Lumen Atlas' },
            'second.png': { lorebook: 'Lumen Atlas', title: 'Sailor' },
        };
    });
    await page.goto('/next#lorebooks?file=Lighthouse&avatar=Mira.png');
    const drawer = page.getByRole('dialog', { name: 'Lorebooks' });
    const button = (name: string) => drawer.getByRole('button', { name, exact: true });
    await drawer.getByRole('button', { name: /Global books/ }).click();
    await expect(drawer.getByRole('checkbox', { name: 'Missing (missing)' })).toBeChecked();
    await drawer.getByRole('checkbox', { name: 'Lumen Atlas' }).check();
    await button('Save settings').click();
    await button('Open Lumen Atlas').click();
    await button('Book actions').click();
    page.once('dialog', (dialog) => dialog.accept('Seafarers'));
    await button('Rename').click();
    await expect(drawer.getByText('Seafarers', { exact: true })).toBeVisible();
    expect(fs.existsSync(file('Lumen Atlas'))).toBe(false);
    expect(fs.readFileSync(file('Seafarers'), 'utf8')).toBe(data);
    const updated = JSON.parse(readCard(fs.readFileSync(card)));
    original.data.extensions.world = 'Seafarers';
    expect(updated).toEqual(original);
    expect(fs.readFileSync(dual).equals(withV3(fs.readFileSync(card)))).toBe(true);
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.world_info_settings.world_info).toEqual({
        globalSelect: ['Missing', 'Seafarers'],
        charLore: [{ name: 'Other', extraBooks: ['North', 'Seafarers'], custom: 1 }],
    });
    expect(settings.power_user).toMatchObject({
        persona_description_lorebook: 'Seafarers',
        persona_descriptions: {
            'user-default.png': { lorebook: 'Seafarers' },
            'second.png': { lorebook: 'Seafarers', title: 'Sailor' },
        },
    });
    await button('Close').click();
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await page.getByRole('button', { name: 'Chat options' }).click();
    const select = page.getByLabel('Chat lorebook');
    await expect(select).toHaveValue('Seafarers');
    const saved = page.waitForResponse('**/api/chats/save');
    await select.selectOption('');
    expect((await saved).ok()).toBe(true);
    expect(JSON.parse(fs.readFileSync(chat, 'utf8').split('\n')[0]).chat_metadata).toEqual({ integrity: 'first' });
});
