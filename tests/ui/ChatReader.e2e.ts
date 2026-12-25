import fs from 'node:fs';
import path from 'node:path';
import { editMessage, sendMessage } from '../golden/actions.ts';
import { connectToMock, readChats, replyInTurn, SERAPHINA } from '../util/chat-steps.ts';
import { test, expect } from '../util/e2e-fixtures.ts';

test('a chat with media and saved automatic actions can still send text and keep its files', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    replyInTurn(mock, ['Yes.']);
    server.changeSettings(({ oai_settings, power_user, extension_settings }) => {
        extension_settings.vectors = { source: '', enabled_files: true, size_threshold: 0 };
        oai_settings.request_images = true;
        power_user.auto_continue = { enabled: true, allow_chat_completions: true, target_length: 200 };
        power_user.auto_swipe = true;
        power_user.auto_swipe_minimum_length = 100;
        power_user.expand_message_actions = true;
    });
    const settings = path.join(server.userDir, 'settings.json');
    const before = fs.readFileSync(settings, 'utf8');
    const folder = path.join(server.userDir, 'chats', SERAPHINA.chatFolder);
    fs.mkdirSync(folder, { recursive: true });
    const media = [
        { type: 'video', url: '/files/boat.mp4', title: 'The harbour', append_title: true },
        { type: 'audio', url: '/files/waves.ogg' },
    ];
    const files = [{ name: 'Course.txt', text: 'Steer by the stars.' }];
    const greeting = { name: SERAPHINA.name, mes: 'I remember.', extra: { media, files } };
    fs.writeFileSync(path.join(folder, 'Trip.jsonl'), JSON.stringify(greeting));
    await page.goto('/#chat?file=Trip&avatar=default_Seraphina.png');
    await expect(page.getByRole('link', { name: 'Download audio' })).toHaveAttribute('href', /waves\.ogg$/);
    await expect(page.getByText(/Auto-swipe is unavailable/)).toBeVisible();
    const request = page.waitForRequest('**/api/backends/chat-completions/generate');
    await sendMessage(page, 'Can you hear it? {{bias "Listen closely"}}');
    expect((await request).postDataJSON()).toMatchObject({ request_images: false });
    const messages = () => readChats(server, SERAPHINA.chatFolder)[0].messages;
    await expect.poll(() => messages().at(-1)?.mes).toBe('Yes.');
    expect(messages()[0]).toEqual(greeting);
    expect(messages()[1]).toMatchObject({ mes: 'Can you hear it?', extra: { bias: ' Listen closely' } });
    const prompt = JSON.stringify(mock.generations[0].body);
    expect(prompt).toContain('The harbour');
    expect(prompt).toContain('Steer by the stars.');
    expect(prompt).toContain('Listen closely');
    expect(prompt).not.toContain('waves.ogg');
    expect(mock.generations).toHaveLength(1);
    await editMessage(page.getByRole('article').nth(1), 'What was that? {{bias "Look around"}}');
    await expect.poll(() => messages()[1].extra).toMatchObject({ bias: ' Look around' });
    expect(fs.readFileSync(settings, 'utf8')).toBe(before);
});

test('prompt macros can use temporary globals without writing to settings or requiring displayed history', async ({
    page,
    server,
    mock,
}) => {
    connectToMock(server, mock);
    replyInTurn(mock, ['A sail.']);
    const settings = path.join(server.userDir, 'settings.json');
    const before = fs.readFileSync(settings, 'utf8');
    await page.goto('/#chat?file=Temporary+chat&avatar=');
    await sendMessage(page, '{{setglobalvar::sea::blue}}The sea is {{getglobalvar::sea}}.{{firstDisplayedMessageId}}');
    await expect(page.getByRole('article').last()).toContainText('A sail.');
    expect(JSON.stringify(mock.generations[0].body)).toContain('The sea is blue.');
    expect(fs.readFileSync(settings, 'utf8')).toBe(before);
});

test('a long chat opens at the latest message and prepending older turns keeps the reading position', async ({
    page,
    server,
}) => {
    const [avatar] = fs.readdirSync(path.join(server.userDir, 'characters')).filter((name) => name.endsWith('.png'));
    const folder = path.join(server.userDir, 'chats', path.parse(avatar).name);
    fs.mkdirSync(folder, { recursive: true });
    const title = 'Harbour #1 + lights';
    const file = path.join(folder, title + '.jsonl');
    const messages = Array.from({ length: 100 }, (_, index) => ({
        name: 'Ivy',
        is_user: true,
        mes: 'Log entry ' + index,
        send_date: '2025-06-02@08h00m00s',
    }));
    const rows = [
        { character_name: 'Mira', user_name: 'Ivy', chat_metadata: { integrity: 'original' } },
        ...messages,
        { name: 'Mira', mes: 'Original', extra: { display_text: '*She nods.* “I remember.”' } },
    ];
    const saved = rows.map((row) => JSON.stringify(row)).join('\r\n');
    fs.writeFileSync(file, saved);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await page.getByRole('link', { name: title }).click();
    const log = page.getByRole('region', { name: 'Messages' });
    const last = log.getByText('“I remember.”');
    await expect(last).toBeInViewport();
    await expect(log.locator('em')).toHaveText('She nods.');
    await expect(log.getByText('Log entry 0', { exact: true })).toHaveCount(0);
    const anchor = log.getByRole('article').first();
    const first = await anchor.locator('p').innerText();
    const top = await log.evaluate((view) => {
        view.scrollTop = 0;
        const first = view.querySelector('article');
        if (!first) throw new Error('Expected a visible message');
        return first.getBoundingClientRect().top;
    });
    await expect(anchor).not.toContainText(first);
    const previous = log.getByRole('article').filter({ hasText: first });
    await expect.poll(() => previous.evaluate((row) => row.getBoundingClientRect().top)).toBeCloseTo(top, 0);

    // Docking beside the same chat should only move it horizontally.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1280, height: 800 });
    const chats = page.getByRole('button', { name: 'Chats', exact: true });
    await expect(chats).toBeVisible();
    const position = () =>
        log.evaluate((view) => ({
            left: view.getBoundingClientRect().left,
            width: view.clientWidth,
            scroll: view.scrollTop,
        }));
    const before = await position();
    await chats.click();
    const drawer = page.getByRole('dialog', { name: 'Chats' });
    await expect(drawer).toBeVisible();
    const after = await position();
    expect(after.left).toBeGreaterThan(await drawer.evaluate((el) => el.getBoundingClientRect().right));
    expect(after).toEqual({ ...before, left: after.left });
    await chats.click();
    await expect.poll(position).toEqual(before);

    await page.getByRole('button', { name: 'Jump to latest message' }).click();
    await expect(last).toBeInViewport();
    await page.reload();
    await expect(last).toBeInViewport();
    expect(fs.readFileSync(file, 'utf8')).toBe(saved);
});

test('a group opens by chat ID, keeps a headerless first message and recovers when its file is restored', async ({
    page,
    server,
}) => {
    const id = '1700000000001';
    const group = {
        id: '1700000000000',
        name: 'Crew',
        chat_id: id,
        members: ['default_Seraphina.png'],
        hideMutedSprites: 'true',
        auto_mode_delay: '9',
    };
    const groupFile = path.join(server.userDir, 'groups', group.id + '.json');
    fs.writeFileSync(groupFile, JSON.stringify(group));
    const file = path.join(server.userDir, 'group chats', id + '.jsonl');
    const saved = JSON.stringify({ name: 'Bram', mes: 'All aboard!' });
    fs.writeFileSync(file, saved);
    await page.goto('/');
    const link = page.getByRole('link', { name: /Group chat/ });
    await expect(link).toBeVisible();
    fs.unlinkSync(file);
    await link.click();
    await expect(page.getByRole('alert')).toContainText('Could not open this chat');
    await page.getByRole('button', { name: 'Restore backup' }).click();
    const recovery = page.getByRole('dialog', { name: 'Restore backup' });
    await expect(recovery).toContainText('Crew');
    await recovery.getByRole('button', { name: 'Close', exact: true }).click();
    fs.writeFileSync(file, saved);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('article')).toContainText('All aboard!');
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText(id);
    await page.goBack();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('article')).toContainText('All aboard!');
    await page.getByRole('button', { name: 'Message actions' }).click();
    await page.getByRole('menuitem', { name: 'Hide from prompt' }).click();
    await expect
        .poll(() => fs.readFileSync(file, 'utf8'))
        .toBe(JSON.stringify({ name: 'Bram', mes: 'All aboard!', is_system: true }));
    await page.getByRole('button', { name: 'Chats', exact: true }).click();
    await page.getByRole('button', { name: 'Chat options' }).click();
    await page.getByRole('button', { name: 'Edit group' }).click();
    await page.getByLabel('Group name').fill('Watch');
    await page.getByRole('button', { name: 'Save group' }).click();
    await expect.poll(() => JSON.parse(fs.readFileSync(groupFile, 'utf8'))).toMatchObject({ ...group, name: 'Watch' });
});
