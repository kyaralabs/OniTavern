import { mount, unmount } from 'svelte';
import { expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import Start from './Start.svelte';
import './app.css';

test('Back closes the preview sheet and restores focus on a phone', async ({ onTestFinished }) => {
    await page.viewport(320, 568);
    const app = mount(Start, { target: document.body });
    onTestFinished(() => unmount(app));

    const about = page.getByRole('button', { name: 'About' });
    const panel = page.getByRole('dialog', { name: 'About this preview' });
    await expect.element(page.getByRole('link', { name: 'Open current interface' })).toHaveAttribute('href', '/');
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
    await about.click();
    await expect.element(panel).toBeVisible();
    expect(location.hash).toBe('#about');
    history.back();
    await expect.element(about).toHaveFocus();
    expect(location.hash).toBe('');

    history.forward();
    await expect.element(panel).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await expect.element(about).toHaveFocus();
    expect(location.hash).toBe('');
});

test('closing a direct link to About stays in the app and preserves the query', async ({ onTestFinished }) => {
    vi.stubGlobal('fetch', async () => Response.json({ pkgVersion: 'incomplete' }));
    const start = location.href;
    history.replaceState(null, '', '?theme=night#about');
    const app = mount(Start, { target: document.body });
    onTestFinished(async () => {
        await unmount(app);
        history.replaceState(null, '', start);
    });

    await expect.element(page.getByText('Unavailable')).toBeVisible();
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.element(page.getByRole('heading', { name: 'Welcome to the tavern' })).toBeVisible();
    expect(location.search).toBe('?theme=night');
    expect(location.hash).toBe('');
});
