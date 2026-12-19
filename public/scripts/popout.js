import { animation_duration } from '../script.js';
import { t } from './i18n.js';

/** @param {HTMLElement} panel */
export function removePopout(panel) {
    if (!panel?.isConnected) return;
    panel.dispatchEvent(new Event('close'));
    $(panel).remove();
}

/** Open a panel in the floating layer, or alongside the chat for lower-priority panels. */
export function openPopout({
    id = '',
    className = '',
    animate = true,
    parent = document.getElementById('floating-panels'),
} = {}) {
    const template = /** @type {HTMLTemplateElement} */ (document.getElementById('popout_template'));
    const panel = /** @type {HTMLDivElement} */ (template.content.firstElementChild.cloneNode(true));
    if (id) panel.id = id;
    if (className) panel.classList.add(className);
    const close = panel.querySelector('button');
    close.setAttribute('aria-label', t`Close`);
    close.addEventListener(
        'click',
        () => {
            if (!animate) return removePopout(panel);
            panel.inert = true;
            $(panel)
                .stop()
                .fadeOut(animation_duration, () => removePopout(panel));
        },
        { once: true },
    );
    parent.append(panel);
    if (animate) $(panel).css('opacity', 0).fadeTo(animation_duration, 1);
    return panel;
}

/**
 * Move the live drawer contents so inputs, pagination and listeners survive both moves.
 * @param {string} id
 * @param {HTMLElement} content
 */
export function toggleDrawerPopout(id, content) {
    const existing = document.getElementById(id);
    if (existing) {
        existing.querySelector('button').click();
        return;
    }

    const panel = openPopout({ id });
    const placeholder = document.createElement('small');
    placeholder.className = 'flex-container justifyCenter wide100p';
    placeholder.textContent = t`Currently popped out`;
    content.replaceWith(placeholder);
    panel.append(content);
    panel.addEventListener('close', () => placeholder.replaceWith(content), { once: true });
}
