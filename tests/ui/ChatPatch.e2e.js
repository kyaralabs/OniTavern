import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.ts';
import { openCharacter, SERAPHINA } from '../journeys/journey-utils.ts';

test('a lost append reply and a queued edit save each message once and respect a later external change', async ({
    page,
    server,
}) => {
    await openApp(page);
    const name = await page.evaluate(() => window.SillyTavern.getContext().characters[0].chat);
    const file = path.join(server.userDir, 'chats', SERAPHINA.chatFolder, name + '.jsonl');
    const header = { chat_metadata: { integrity: 'long-chat' }, user_name: 'unused', character_name: 'unused' };
    const messages = Array.from({ length: 100 }, (_, i) => {
        const mes = 'Message ' + i;
        return { name: SERAPHINA.name, mes, extra: {}, swipes: [mes], swipe_id: 0, swipe_info: [{ extra: {} }] };
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, [header, ...messages].map((row) => JSON.stringify(row)).join('\r\n'));
    await openCharacter(page, SERAPHINA.name);

    // Commit the append, then drop its response. The full retry must finish before the next edit.
    const writes = [];
    await page.route('**/api/chats/{save,patch}', async (route) => {
        writes.push(route.request().postDataJSON());
        if (writes.length > 1) return route.continue();
        expect((await route.fetch()).ok()).toBe(true);
        await route.abort();
    });
    const saved = await page.evaluate(async () => {
        const { chat, saveChat } = await import('/script.js');
        chat.push({ name: 'User', is_user: true, mes: 'Appended' });
        const first = saveChat();
        chat[10].mes = 'Edited';
        return Promise.all([first, saveChat()]);
    });
    expect(saved).toEqual([true, true]);
    expect(writes).toMatchObject([
        { offset: 100, messages: [{ mes: 'Appended' }] },
        { base_revision: writes[0].revision, chat: expect.any(Array) },
        { offset: 10, messages: [{ mes: 'Edited' }] },
    ]);
    const read = () => fs.readFileSync(file, 'utf8');
    const rows = read()
        .split('\n')
        .slice(1)
        .map((line) => JSON.parse(line).mes);
    const expected = messages.map((message) => message.mes);
    expected[10] = 'Edited';
    expect(rows).toEqual([...expected, 'Appended']);

    const newer = read().replace('Edited', 'Changed elsewhere');
    fs.writeFileSync(file, newer);
    const unsaved = await page.evaluate(async () => {
        const { chat, doNewChat } = await import('/script.js');
        chat[10].mes = 'Stale';
        await doNewChat({ deleteCurrentChat: true });
        return chat[10]?.mes;
    });
    expect(unsaved).toBe('Stale');
    expect(read()).toBe(newer);
});
