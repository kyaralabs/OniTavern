import { test, expect, openApp } from '../util/e2e-fixtures.ts';

test.describe('World Info Rename Chat Lore', () => {
    test.beforeEach(({ page }) => openApp(page));

    test('should retarget chat lore metadata after lorebook rename', async ({ page }) => {
        const oldName = 'STAGE_REPRO_ALPHA';
        const newName = 'STAGE_REPRO_BETA';

        await page.evaluate(
            async ({ oldName, newName }) => {
                const { createNewWorldInfo, openWorldInfoEditor, METADATA_KEY } =
                    await import('/scripts/world-info.js');
                const { chat_metadata } = await import('/script.js');
                const { Popup, POPUP_RESULT } = await import('/scripts/popup.js');

                const created = await createNewWorldInfo(oldName, { interactive: false });
                if (!created) {
                    throw new Error(`Failed to create world info '${oldName}'`);
                }

                chat_metadata[METADATA_KEY] = oldName;

                await openWorldInfoEditor(oldName);

                Popup.show.input = async () => newName;
                Popup.show.confirm = async () => POPUP_RESULT.NEGATIVE;

                const renameButton = document.querySelector('#world_popup_name_button');
                if (!renameButton) {
                    throw new Error('Could not find #world_popup_name_button');
                }

                renameButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            },
            { oldName, newName },
        );

        // Selecting the renamed lorebook in the editor is the last step of a rename.
        await expect(page.locator('#world_editor_select option:checked')).toHaveText(newName);

        const result = await page.evaluate(
            async ({ oldName, newName }) => {
                const { METADATA_KEY } = await import('/scripts/world-info.js');
                const { chat_metadata } = await import('/script.js');
                return {
                    metadataAfter: chat_metadata[METADATA_KEY],
                    hasOldWorld: $('#world_editor_select option')
                        .toArray()
                        .some((option) => String($(option).text()) === oldName),
                    hasNewWorld: $('#world_editor_select option')
                        .toArray()
                        .some((option) => String($(option).text()) === newName),
                };
            },
            { oldName, newName },
        );

        expect(result.hasOldWorld).toBe(false);
        expect(result.hasNewWorld).toBe(true);
        expect(result.metadataAfter).toBe(newName);
    });
});
