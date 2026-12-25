const marks: Record<string, string> = { KeyB: '**', KeyI: '*', KeyU: '__', KeyK: '`' };

export function markdownShortcut(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || !event.ctrlKey || event.altKey || event.metaKey) return;
    const field = event.target;
    if (!(field instanceof HTMLTextAreaElement) || !field.hasAttribute('data-markdown') || field.readOnly) return;
    const mark = event.shiftKey ? (event.code === 'Backquote' ? '~~' : '') : marks[event.code];
    if (!mark) return;
    event.preventDefault();
    if (event.repeat) return;

    const { value, selectionStart: start, selectionEnd: end } = field;
    let from = start;
    let to = end;
    if (start === end && /\S/.test(value.charAt(start - 1)) && /\S/.test(value.charAt(end))) {
        // A caret inside a word toggles that word without moving to its end.
        while (/\S/.test(value.charAt(from - 1))) from--;
        while (/\S/.test(value.charAt(to))) to++;
    }

    const width = mark.length;
    let offset = width;
    let text = value.slice(from, to);
    if (start !== end && value.slice(0, start).endsWith(mark) && value.startsWith(mark, end)) {
        from -= width;
        to += width;
        offset = -width;
    } else if (start === end && text.length >= width * 2 && text.startsWith(mark) && text.endsWith(mark)) {
        text = text.slice(width, -width);
        offset = -width;
    } else {
        // Double-click selection can include the space following a word.
        if (text.endsWith(' ')) {
            to--;
            text = text.slice(0, -1);
        }
        text = mark + text + mark;
    }
    // Keep formatting in the same undo history as typing.
    field.setSelectionRange(from, to);
    if (!document.execCommand('insertText', false, text)) {
        field.setRangeText(text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const caret = Math.max(from, Math.min(start + offset, from + text.length));
    field.setSelectionRange(caret, start === end ? caret : Math.min(end, to) + offset);
}
