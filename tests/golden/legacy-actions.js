import { expect, openApp } from '../util/e2e-fixtures.js';
import { prepareGoldenPage } from './golden-utils.js';

export { chooseOption, sendMessage } from '../journeys/journey-utils.js';

/** @typedef {import('@playwright/test').Page} Page */

/** @param {Page} page */
export async function openGoldenApp(page) {
    await prepareGoldenPage(page);
    await openApp(page);
    await page.waitForFunction(
        () => document.querySelectorAll('#rm_print_characters_block .character_select').length > 0,
    );
    await page.waitForFunction(() => window['SillyTavern'].getContext().onlineStatus !== 'no_connection');
}

/**
 * @typedef {{group: string} | {avatar: string, chat?: string|null, preset?: string, persona?: string}} Chat
 * A null chat starts a new one. An omitted chat opens the character's last one.
 */

/**
 * @param {Page} page
 * @param {Chat} target
 */
export async function openChat(page, target) {
    await page.evaluate(async (target) => {
        if ('group' in target) {
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(target.group);
            return;
        }

        const { avatar, chat, preset, persona } = target;
        if (preset) {
            const { openai_setting_names } = await import('/scripts/openai.js');
            const { getPresetManager } = await import('/scripts/preset-manager.js');
            const value = openai_setting_names[preset];
            if (value === undefined) throw new Error(`Preset ${preset} is not loaded`);
            await getPresetManager('openai').selectPreset(String(value));
        }

        const script = await import('/script.js');
        const id = script.characters.findIndex((x) => x.avatar === avatar);
        if (id < 0) throw new Error(`Character ${avatar} is not loaded`);
        await script.selectCharacterById(id);
        if (chat === null) {
            await script.doNewChat();
        } else if (chat !== undefined) {
            await script.openCharacterChat(chat);
        }

        // Opening a chat selects the default persona, so switch after it.
        if (persona) {
            const { setUserAvatar } = await import('/scripts/personas.js');
            await setUserAvatar(persona, { toastPersonaNameChange: false });
        }
    }, target);
}

/**
 * @param {Page} page
 * @param {number} id
 * @param {string[]} urls
 */
export async function attachImages(page, id, urls) {
    await page.evaluate(
        ({ id, urls }) => {
            const { extra } = window['SillyTavern'].getContext().chat[id];
            extra.media_display = 'list';
            extra.media = urls.map((url) => ({ type: 'image', url }));
        },
        { id, urls },
    );
}

/** @param {Page} page */
export async function waitForGeneration(page) {
    await page.waitForFunction(() => document.body.dataset.generating === undefined);
}

/**
 * @param {Page} page
 * @param {string} text
 */
export function errorNotice(page, text) {
    return page.locator('.toast-error').filter({ hasText: text });
}

/** @param {Page} page */
export async function waitForGroupIdle(page) {
    await page.waitForFunction(async () => !(await import('/scripts/group-chats.js')).is_group_generating);
    await expect(page.locator('#send_but')).toBeVisible();
}

/**
 * @param {Page} page
 * @param {number} id
 */
export function message(page, id) {
    const row = page.locator(`#chat .mes[mesid="${id}"]`);
    return {
        text: row.locator('.mes_text'),
        reasoning: row.locator('.mes_reasoning'),
        /** @param {string} text */
        async edit(text) {
            await row.locator('.mes_edit').dispatchEvent('click');
            await row.locator('#curEditTextarea').fill(text);
            const saved = page.waitForResponse('**/api/chats/save');
            await row.locator('.mes_edit_done').dispatchEvent('click');
            await saved;
        },
    };
}

/**
 * @param {Page} page
 * @param {string} script
 */
export async function runScript(page, script) {
    return page.evaluate(async (script) => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        return (await executeSlashCommandsWithOptions(script, { handleParserErrors: false })).pipe;
    }, script);
}

/**
 * @param {Page} page
 * @param {string} text
 */
export async function expandMacros(page, text) {
    return page.evaluate(async (text) => (await import('/script.js')).substituteParams(text), text);
}

/** @param {Page} page */
export async function scriptingRegistry(page) {
    return page.evaluate(async () => {
        const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
        const { MacroRegistry } = await import('/scripts/macros/engine/MacroRegistry.js');
        const { extensionNames } = await import('/scripts/extensions.js');
        // Read actual lookup keys, including hidden aliases.
        const commands = Object.entries(SlashCommandParser.commands).map(([key, { name }]) =>
            key === name ? key : `${key} -> ${name}`,
        );
        const macros = MacroRegistry.getAllMacros().map(({ name, aliasOf }) =>
            aliasOf ? `${name} -> ${aliasOf}` : name,
        );
        return { extensionNames, commands: commands.sort(), macros: macros.sort() };
    });
}
