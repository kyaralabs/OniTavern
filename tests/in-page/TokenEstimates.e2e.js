import { test, expect } from './fixtures.js';

test('/trimtokens keeps the requested end and whole graphemes within /tokens', async ({ page }) => {
    const results = await page.evaluate(async () => {
        const { executeSlashCommandsWithOptions: run } = await import('/scripts/slash-commands.js');
        const text = 'start 👩🏾‍🚀👩🏾‍🚀👩🏾‍🚀 end';
        return Promise.all(
            ['start', 'end'].map(async (direction) => {
                const part = String((await run('/trimtokens direction=' + direction + ' limit=5 ' + text)).pipe);
                return { part, count: Number((await run('/tokens ' + part)).pipe) };
            }),
        );
    });
    expect(results[0].part.trim()).toBe('start');
    expect(results[1].part.trim()).toBe('end');
    for (const { count } of results) expect(count).toBeLessThanOrEqual(5);
});
