export async function copyText(text: string, button?: HTMLButtonElement) {
    if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        return true;
    }

    // Plain HTTP on a LAN needs a selection inside the active drawer's focus trap.
    const field = document.createElement('textarea');
    field.className = 'sr-only';
    field.readOnly = true;
    field.value = text;
    if (button) button.after(field);
    else document.body.append(field);
    try {
        field.select();
        return document.execCommand('copy');
    } finally {
        field.remove();
        button?.focus({ preventScroll: true });
    }
}
