import { test, expect } from './fixtures.js';

test('in-chat injections respect async filters at depth zero and earlier in the chat', async ({ page }) => {
    const prompts = await page.evaluate(async () => {
        const script = await import('/script.js');
        const position = script.extension_prompt_types.IN_CHAT;
        const role = script.extension_prompt_roles.SYSTEM;
        const results = [];
        try {
            for (const depth of [0, 4]) {
                script.setExtensionPrompt('testExclude', 'Excluded', position, depth, false, role, async () => false);
                script.setExtensionPrompt('testInclude', 'Included', position, depth, false, role, async () => true);
                results.push(await script.getExtensionPrompt(position, depth, '\n', role, false));
            }
        } finally {
            delete script.extension_prompts.testExclude;
            delete script.extension_prompts.testInclude;
        }
        return results;
    });
    expect(prompts).toEqual(['Included', 'Included']);
});
