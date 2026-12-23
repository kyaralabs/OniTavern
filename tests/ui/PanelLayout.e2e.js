import fs from 'node:fs';
import path from 'node:path';
import { test, expect, openApp } from '../util/e2e-fixtures.ts';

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

/** @param {string} userDir */
function createGroup(userDir) {
    fs.writeFileSync(
        path.join(userDir, 'groups/123.json'),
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
    createGroup(server.userDir);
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
    await close('body > .zoomed_avatar', 'body > .zoomed_avatar .popout-close');
    await page.locator('#qr--popoutTrigger').click();
    await check('#qr--popout', [0, 400, -1, 100]);
    await page.keyboard.press('Escape');
    await expect(page.locator('#qr--popoutTrigger')).toBeVisible();
    await page.locator('#qr--popoutTrigger').click();
    await close('#qr--popout', '#qr--popout .popout-close');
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
            closeButton: '#summaryExtensionPopout .popout-close',
            bounds: [0, 400, -1, 140, 210],
        },
    ]) {
        await page.locator(button).dispatchEvent('click');
        await check(panel, bounds);
        await close(panel, closeButton);
    }
    const summaryToggle = page.locator('#summaryExtensionPopoutButton');
    await summaryToggle.dispatchEvent('click');
    await page.locator('#memory_contents').fill('Current draft');
    await page.locator('#summarySettingsBlockToggle').click();
    await expect(page.locator('#summarySettingsBlock')).toBeVisible();
    await summaryToggle.dispatchEvent('click');
    await expect(page.locator('#memory_settings #memory_contents')).toHaveValue('Current draft');
    await summaryToggle.dispatchEvent('click');
    await expect(page.locator('#summarySettingsBlock')).toBeVisible();
    await close('#summaryExtensionPopout', '#summaryExtensionPopout .popout-close');
    await setExpression(page, 'joy');
    await expect(page.locator('#expression-image')).toHaveAttribute('src', /joy\.png/);
    await check('#expression-holder', [0, 400, -1, 600, 610]);
    await setExpression(page, '#reset');
    await expect(page.locator('#expression-image')).toHaveAttribute('src', '');
    await page.locator('#show_gallery_wand_button').dispatchEvent('click');
    await check('#gallery', [0, 400, -1, 290, 430]);
    await page.locator('#gallery [title="joy.png"]').first().click();
    await check('.gallery-media', [0, 400, -1, 600, 615]);
    await close('.gallery-media', '.gallery-media .popout-close');
    await close('#gallery', '#gallery .popout-close');
    await page.evaluate(async () => {
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById('123');
    });
    await page.locator('#groupCurrentMemberPopoutButton').dispatchEvent('click');
    await check('#groupMemberListPopout', [0, 400, -1, 450]);
    const members = page.locator('#groupMemberListPopout .group_member');
    const filter = page.locator('#rm_group_members_filter');
    await expect(members).toContainText('Seraphina');
    await expect(filter).toHaveCount(1);
    const searchBox = await filter.boundingBox();
    const closeBox = await page.locator('#groupMemberListPopout .popout-close').boundingBox();
    expect(searchBox.x + searchBox.width).toBeLessThan(closeBox.x);
    await filter.fill('no matching member');
    await expect(members).toHaveCount(0);
    await filter.blur();
    await page.keyboard.press('Escape');
    await expect(page.locator('#groupMemberListPopout')).toBeHidden();
    await page.locator('#groupCurrentMemberPopoutButton').dispatchEvent('click');
    await expect(filter).toHaveValue('no matching member');
    await filter.clear();
    await expect(members).toContainText('Seraphina');
    await close('#groupMemberListPopout', '#groupMemberListPopout .popout-close');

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
    await page.locator('#expression-image').evaluate((image) => {
        const animate = image.animate.bind(image);
        image.animate = (...args) => {
            image.setAttribute('data-animated', 'true');
            return animate(...args);
        };
    });
    await page.mouse.move(initial.right - 4, initial.bottom - 4);
    await page.mouse.down();
    await page.mouse.move(initial.right - 84, initial.bottom - 84, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => sprite.evaluate((el) => el.clientWidth)).toBeLessThan(initial.width - 50);
    await expect.poll(() => sprite.evaluate((el) => el.clientHeight)).toBeLessThan(initial.height - 50);
    const resized = await sprite.boundingBox();
    await setExpression(page, 'sadness');
    await expect(page.locator('#expression-image')).toHaveAttribute('data-sprite-filename', 'sadness.png');
    await expect(page.locator('#expression-image')).not.toHaveAttribute('data-animated');
    expect(await sprite.boundingBox()).toEqual(resized);
    await page.evaluate(async () => {
        const { saveSettings } = await import('/script.js');
        await saveSettings();
    });
    const settings = JSON.parse(fs.readFileSync(path.join(server.userDir, 'settings.json'), 'utf8'));
    expect(settings.power_user).not.toHaveProperty('movingUIState.expression-holder');
    expect(await showSprite()).toEqual(initial);
});

test('reopening the gallery keeps one drop handler and switching chat closes it', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        s.power_user.reduced_motion = true;
    });
    await openApp(page);
    await selectSeraphina(page);
    const gallery = page.locator('#gallery');
    const toggle = page.locator('#show_gallery_wand_button');
    const chatListeners = () =>
        page.evaluate(async () => {
            const { eventSource, event_types } = await import('/scripts/events.js');
            return eventSource.events[event_types.CHAT_CHANGED].length;
        });
    const initial = await chatListeners();
    await toggle.dispatchEvent('click');
    await gallery.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(gallery).toHaveCount(0);
    expect(await chatListeners()).toBe(initial);

    await toggle.dispatchEvent('click');
    const dropzone = gallery.locator('.drop_target');
    await expect(dropzone).toBeVisible();
    let uploads = 0;
    page.on('request', (request) => {
        if (request.url().endsWith('/api/images/upload')) uploads++;
    });
    const refresh = page.waitForResponse('**/api/images/list');
    await dropzone.evaluate(async (el) => {
        const blob = await (await fetch('/characters/default_Seraphina.png')).blob();
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([blob], 'portrait.png', { type: 'image/png' }));
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer }));
    });
    await refresh;
    await expect(gallery.locator('[title$=".png"]').first()).toBeVisible();
    expect(uploads).toBe(1);
    // Change chats while a refresh is in flight. Its response must not reopen the old gallery.
    await page.route(
        '**/api/images/list',
        async (route) => {
            await page.evaluate(async () => {
                const { eventSource, event_types } = await import('/scripts/events.js');
                await eventSource.emit(event_types.CHAT_CHANGED);
            });
            await route.continue();
        },
        { times: 1 },
    );
    await gallery.locator('.gallery-folder-input').fill('Landscapes');
    await gallery.locator('[title="Change gallery folder"]').click();
    await expect(page.getByText('Gallery folder changed to Landscapes')).toBeVisible();
    await expect(gallery).toHaveCount(0);
});

test.describe('touch screens', () => {
    test.use({ hasTouch: true, viewport: { width: 390, height: 700 } });

    test('the enlarged avatar can be dismissed without hover', async ({ page, server }) => {
        server.changeSettings((s) => {
            s.power_user.auto_connect = false;
            s.power_user.reduced_motion = true;
        });
        await openApp(page);
        await selectSeraphina(page);
        await page.locator('#chat .mes .avatar').first().tap();
        const avatar = page.locator('body > .zoomed_avatar');
        const close = avatar.getByRole('button', { name: 'Close' });
        await expect(close).toBeInViewport({ ratio: 1 });
        await expect(avatar.locator('.panelControlBar')).toHaveCSS('opacity', '1');
        await close.tap();
        await expect(avatar).toHaveCount(0);
    });
});

test('visual novel sprites update the live group image and keep the solo ID unique', async ({ page, server }) => {
    createGroup(server.userDir);
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        s.power_user.reduced_motion = true;
        s.power_user.waifuMode = true;
    });
    await openApp(page);
    await page.evaluate(async () => {
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById('123');
    });
    const sprite = page.locator('#visual-novel-wrapper .expression-holder img');
    for (const expression of ['joy', 'sadness']) {
        await page.evaluate(async (label) => {
            const { sendExpressionCall } = await import('/scripts/extensions/expressions/index.js');
            await sendExpressionCall('Seraphina', label);
        }, expression);
        await expect(sprite).toHaveCount(1);
        await expect(sprite).toBeVisible();
        await expect(sprite).toHaveAttribute('data-sprite-filename', expression + '.png');
        await expect(sprite).toHaveAttribute('data-sprite-folder-name', 'Seraphina');
        await expect(page.locator('#expression-image')).toHaveCount(1);
    }
});

test('a chat refresh during close keeps Quick Replies in the chat bar', async ({ page, server }) => {
    server.changeSettings((s) => {
        s.power_user.auto_connect = false;
        s.power_user.reduced_motion = false;
        s.extension_settings.quickReply.quickReplyEnabled = true;
    });
    await openApp(page);
    await page.locator('#qr--popoutTrigger').click();
    await page.locator('#qr--popout .popout-close').evaluate(async (button) => {
        const { eventSource, event_types } = await import('/scripts/events.js');
        /** @type {HTMLButtonElement} */ (button).click();
        await eventSource.emit(event_types.CHAT_CHANGED);
    });
    await expect(page.locator('#qr--popoutTrigger')).toBeVisible();
    await expect(page.locator('#qr--popout')).toHaveCount(0);
});
