import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.js';

const panels = [
    'sheld',
    'left-nav-panel',
    'right-nav-panel',
    'WorldInfo',
    'floatingPrompt',
    'logprobsViewer',
    'summaryExtensionPopout',
    'groupMemberListPopout',
    'qr--popout',
    'gallery',
    'draggable_joy',
    'expression-holder',
    'zoomFor_default_Seraphina',
];

/** @param {import('@playwright/test').Page} page */
async function selectSeraphina(page) {
    await page.evaluate(async () => {
        const { characters, selectCharacterById } = await import('/script.js');
        await selectCharacterById(characters.findIndex((character) => character.name === 'Seraphina'));
    });
}

/** @param {import('@playwright/test').Page} page @param {string} name */
async function setExpression(page, name) {
    await page.evaluate(async (name) => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        await executeSlashCommandsWithOptions('/expression-set ' + name);
    }, name);
}

test('saved MovingUI positions are discarded and panels still open and close', async ({ page, server }) => {
    test.slow();
    await page.setViewportSize({ width: 1600, height: 900 });
    const layouts = path.join(server.userDir, 'movingUI');
    expect(fs.existsSync(layouts)).toBe(false);
    fs.mkdirSync(layouts);
    const layout = path.join(layouts, 'Custom.json');
    const original = JSON.stringify({ name: 'Custom', movingUIState: { sheld: { left: 3000 } } });
    fs.writeFileSync(layout, original);

    const folder = path.join(server.userDir, 'user/images/Seraphina');
    fs.mkdirSync(folder, { recursive: true });
    fs.copyFileSync(path.join(server.userDir, 'characters/Seraphina/joy.png'), path.join(folder, 'joy.png'));
    fs.writeFileSync(
        path.join(server.userDir, 'groups/123.json'),
        JSON.stringify({
            id: '123',
            name: 'Group',
            members: ['default_Seraphina.png'],
            disabled_members: [],
            chat_id: '123',
            chats: ['123'],
            chat_metadata: {},
        }),
    );
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        s.power_user.reduced_motion = true;
        s.extension_settings.quickReply.quickReplyEnabled = true;
        s.extension_settings.memory.promptInterval = 0;
        s.power_user.movingUI = true;
        s.power_user.movingUIPreset = 'Custom';
        s.power_user.movingUIState = Object.fromEntries(
            panels.map((id) => [id, { left: 3000, top: 2000, width: 111, height: 222 }]),
        );
    });
    const saved = page.waitForResponse((response) => response.url().endsWith('/api/settings/save') && response.ok());
    await openApp(page);
    await page.getByText(/MovingUI was removed/).click();
    await saved;
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    for (const key of ['movingUI', 'movingUIState', 'movingUIPreset'])
        expect(settings.power_user).not.toHaveProperty(key);
    expect(fs.readFileSync(layout, 'utf8')).toBe(original);

    // Measured with MovingUI off at 1600 × 900. Content heights vary with font metrics.
    /** @param {string} selector @param {number[]} bounds Left, width, top (or -1 for bottom-aligned), min and max height */
    async function check(selector, [left, width, top, minHeight, maxHeight = minHeight]) {
        const panel = page.locator(selector);
        await expect(panel).toBeVisible();
        await expect(panel).toHaveCSS('resize', selector === '#expression-holder' ? 'both' : 'none');
        const inline = await panel.evaluate((el) =>
            ['top', 'right', 'bottom', 'left', 'width', 'height', 'margin'].filter((key) =>
                el.style.getPropertyValue(key),
            ),
        );
        expect(inline, selector).toEqual([]);
        await expect(async () => {
            const box = await panel.evaluate((el) => el.getBoundingClientRect().toJSON());
            expect(box, selector).toMatchObject({ left, width, ...(top === -1 ? { bottom: 900 } : { top }) });
            expect(box.height, selector).toBeGreaterThanOrEqual(minHeight);
            expect(box.height, selector).toBeLessThanOrEqual(maxHeight);
        }).toPass({ timeout: 5000 });
    }
    const close = async (/** @type {string} */ panel, /** @type {string} */ button) => {
        await page.locator(button).click();
        await expect(page.locator(panel)).toBeHidden();
    };
    await check('#sheld', [400, 800, 35, 864]);
    for (const { panel, button, bounds } of [
        { panel: '#left-nav-panel', button: '#leftNavDrawerIcon', bounds: [0, 399, 0, 865] },
        { panel: '#right-nav-panel', button: '#rightNavDrawerIcon', bounds: [1201, 399, 0, 865] },
        { panel: '#WorldInfo', button: '#WIDrawerIcon', bounds: [400, 800, 35, 180, 260] },
    ]) {
        await page.locator(button).click();
        await check(panel, bounds);
        await close(panel, button);
    }
    await selectSeraphina(page);
    await page.locator('#chat .mes .avatar').first().click();
    await check('body > .zoomed_avatar', [0, 400, -1, 600, 610]);
    await close('body > .zoomed_avatar', 'body > .zoomed_avatar .dragClose');
    await page.locator('#qr--popoutTrigger').click();
    await check('#qr--popout', [0, 400, -1, 100]);
    await page.keyboard.press('Escape');
    await expect(page.locator('#qr--popoutTrigger')).toBeVisible();
    await page.locator('#qr--popoutTrigger').click();
    await close('#qr--popout', '#qr--popout .floating_panel_close');
    for (const { panel, button, closeButton, bounds } of [
        {
            panel: '#floatingPrompt',
            button: '#option_toggle_AN',
            closeButton: '#ANClose',
            bounds: [0, 399, 0, 540, 680],
        },
        {
            panel: '#logprobsViewer',
            button: '#option_toggle_logprobs',
            closeButton: '#logprobsViewerClose',
            bounds: [0, 399, 0, 170, 260],
        },
        {
            panel: '#summaryExtensionPopout',
            button: '#summaryExtensionPopoutButton',
            closeButton: '#summaryExtensionPopoutClose',
            bounds: [0, 400, -1, 140, 210],
        },
    ]) {
        await page.locator(button).dispatchEvent('click');
        await check(panel, bounds);
        await close(panel, closeButton);
    }
    await setExpression(page, 'joy');
    await expect(page.locator('#expression-image')).toHaveAttribute('src', /joy\.png/);
    await check('#expression-holder', [0, 400, -1, 600, 610]);
    await setExpression(page, '#reset');
    await expect(page.locator('#expression-image')).toHaveAttribute('src', '');
    await page.locator('#show_gallery_wand_button').dispatchEvent('click');
    await check('#gallery', [0, 400, -1, 290, 430]);
    await page.locator('#gallery [title="joy.png"]').first().click();
    await check('.gallery-media', [0, 400, -1, 600, 615]);
    await close('.gallery-media', '.gallery-media .dragClose');
    await close('#gallery', '#gallery .dragClose');
    await page.evaluate(async () => {
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById('123');
    });
    await page.locator('#groupCurrentMemberPopoutButton').dispatchEvent('click');
    await check('#groupMemberListPopout', [0, 400, -1, 450]);
    await expect(page.locator('#groupMemberListPopout .group_member')).toContainText('Seraphina');
    await page.keyboard.press('Escape');
    await expect(page.locator('#groupMemberListPopout')).toBeHidden();
    await page.locator('#groupCurrentMemberPopoutButton').dispatchEvent('click');
    await close('#groupMemberListPopout', '#groupMemberListPopoutClose');

    await openApp(page);
    await expect(page.getByText(/MovingUI was removed/)).toHaveCount(0);
});

test('the native sprite grip resizes the sprite only for the current session', async ({ page, server }) => {
    await page.setViewportSize({ width: 1600, height: 900 });
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        s.power_user.reduced_motion = true;
        s.extension_settings.memory.promptInterval = 0;
    });

    const sprite = page.locator('#expression-holder');
    async function showSprite() {
        await openApp(page);
        await selectSeraphina(page);
        await setExpression(page, 'joy');
        await expect(page.locator('#expression-image')).toHaveAttribute('src', /joy\.png/);
        await page.locator('#expression-image').evaluate((img) => /** @type {HTMLImageElement} */ (img).decode());
        return sprite.evaluate((el) => el.getBoundingClientRect().toJSON());
    }

    const initial = await showSprite();
    await page.mouse.move(initial.right - 4, initial.bottom - 4);
    await page.mouse.down();
    await page.mouse.move(initial.right - 84, initial.bottom - 84, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => sprite.evaluate((el) => el.clientWidth)).toBeLessThan(initial.width - 50);
    await expect.poll(() => sprite.evaluate((el) => el.clientHeight)).toBeLessThan(initial.height - 50);
    await page.evaluate(async () => {
        const { saveSettings } = await import('/script.js');
        await saveSettings();
    });
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.power_user).not.toHaveProperty('movingUIState.expression-holder');
    expect(await showSprite()).toEqual(initial);
});
