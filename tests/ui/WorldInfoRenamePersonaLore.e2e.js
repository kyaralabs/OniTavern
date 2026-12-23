import { test, expect, openApp } from '../util/e2e-fixtures.ts';

test.describe('World Info Rename Persona Lore', () => {
    test.beforeEach(({ page }) => openApp(page));

    test('should retarget persona lore metadata after lorebook rename', async ({ page }) => {
        const oldName = 'STAGE_REPRO_PERSONA_ALPHA';
        const newName = 'STAGE_REPRO_PERSONA_BETA';

        // The persona's descriptor, to check after the rename that it was retargeted.
        const descriptor = await page.evaluateHandle(
            async ({ oldName, newName }) => {
                const { createNewWorldInfo, openWorldInfoEditor } = await import('/scripts/world-info.js');
                const { Popup, POPUP_RESULT } = await import('/scripts/popup.js');
                const { power_user } = await import('/scripts/power-user.js');
                const { getOrCreatePersonaDescriptor, user_avatar } = await import('/scripts/personas.js');

                const created = await createNewWorldInfo(oldName, { interactive: false });
                if (!created) {
                    throw new Error(`Failed to create world info '${oldName}'`);
                }

                power_user.personas[user_avatar] = power_user.personas[user_avatar] || 'STAGE_REPRO_PERSONA';
                power_user.persona_description_lorebook = oldName;
                const descriptor = getOrCreatePersonaDescriptor();
                descriptor.lorebook = oldName;

                await openWorldInfoEditor(oldName);

                Popup.show.input = async () => newName;
                Popup.show.confirm = async () => POPUP_RESULT.NEGATIVE;

                const renameButton = document.querySelector('#world_popup_name_button');
                if (!renameButton) {
                    throw new Error('Could not find #world_popup_name_button');
                }

                renameButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
                return descriptor;
            },
            { oldName, newName },
        );

        // Selecting the renamed lorebook in the editor is the last step of a rename.
        await expect(page.locator('#world_editor_select option:checked')).toHaveText(newName);

        const result = await descriptor.evaluate(
            async (descriptor, { oldName, newName }) => {
                const { power_user } = await import('/scripts/power-user.js');
                return {
                    personaLoreAfter: power_user.persona_description_lorebook,
                    descriptorLoreAfter: descriptor.lorebook,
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
        expect(result.personaLoreAfter).toBe(newName);
        expect(result.descriptorLoreAfter).toBe(newName);
    });
});
