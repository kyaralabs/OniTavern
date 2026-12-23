import { expect, test } from 'vitest';
import { renderMarkdown } from './markdown.ts';

test('dialogue and emphasis keep the original punctuation and leave code and link titles alone', () => {
    const message = document.createElement('template');
    message.innerHTML = renderMarkdown(
        '“_Wait_ for **me**!”\n"Here." __Now__ `"foo_bar" _text_` [map](https://example.com/_path_ "Atlas")',
    );
    const content = message.content;
    expect(content.querySelector('q')?.innerHTML).toBe('“<em>Wait</em> for <strong>me</strong>!”');
    expect(content.querySelector('br + q')?.textContent).toBe('"Here."');
    expect(content.querySelector('u')?.textContent).toBe('Now');
    expect(content.querySelector('code')?.innerHTML).toBe('"foo_bar" _text_');
    expect(content.querySelector('a')?.title).toBe('Atlas');
    expect(content.querySelector('a')?.href).toBe('https://example.com/_path_');
});

test('a saved message keeps local media without inheriting page utilities or loading external images', () => {
    const html = renderMarkdown(
        '<style>p { color: red }</style>\n<span class="hidden" style="color:red">hello</span> ![map](/map.png) ![sea](https://example.com/sea.png)',
    );
    expect(html).toContain('<span class="custom-hidden">hello</span>');
    expect(html).toContain('src="/map.png"');
    expect(html).toContain('sea');
    expect(html).not.toContain('example.com');
});

test('a saved style block applies only to its own message, including child selectors', () => {
    const chat = document.createElement('div');
    document.body.append(chat);
    try {
        const text = '<div class="box"><span class="item">Word</span></div>';
        const message = renderMarkdown('<style>\n.box > .item { color: red; }\n</style>\n' + text);
        chat.innerHTML = '<div>' + message + '</div><div>' + renderMarkdown(text) + '</div>';
        const [styled, plain] = chat.querySelectorAll('span');
        expect(getComputedStyle(styled).color).toBe('rgb(255, 0, 0)');
        expect(getComputedStyle(plain).color).not.toBe('rgb(255, 0, 0)');
    } finally {
        chat.remove();
    }
});
