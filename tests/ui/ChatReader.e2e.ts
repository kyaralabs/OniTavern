import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '../util/e2e-fixtures.ts';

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
    await page.goto('/next');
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
    const group = { id: '1700000000000', name: 'Crew', chat_id: id };
    fs.writeFileSync(path.join(server.userDir, 'groups', group.id + '.json'), JSON.stringify(group));
    const file = path.join(server.userDir, 'group chats', id + '.jsonl');
    const saved = JSON.stringify({ name: 'Bram', mes: 'All aboard!' });
    fs.writeFileSync(file, saved);
    await page.goto('/next');
    const link = page.getByRole('link', { name: /Group chat/ });
    await expect(link).toBeVisible();
    fs.unlinkSync(file);
    await link.click();
    await expect(page.getByRole('alert')).toContainText('Could not open this chat');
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
});
