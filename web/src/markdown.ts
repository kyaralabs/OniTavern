import DOMPurify from 'dompurify';
import showdown from 'showdown';
import { escapeHtml } from '#shared/strings.js';

// These results are stored as system messages. Preserve the command's original
// formatting before the chat renderer applies its own display options.
export function commandMessage(text: string, html: boolean) {
    return html ? DOMPurify.sanitize(new showdown.Converter().makeHtml(text)) : escapeHtml(text);
}

const converter = new showdown.Converter({
    emoji: true,
    literalMidWordUnderscores: true,
    parseImgDimensions: true,
    tables: true,
    underline: true,
    simpleLineBreaks: true,
    strikethrough: true,
    disableForced4SpacesIndentedSublists: true,
});

// Showdown has normalized and padded the lines here, but has yet to turn
// separators such as *** into horizontal rules. Match whole lines literally.
converter.addExtension({
    type: 'lang',
    filter(text, parser) {
        const exclusions: string = parser.getOption('markdown_escape_strings');
        if (!exclusions) return text;
        const lines = new Set(exclusions.split(','));
        return text.replace(/^.+\n/gm, (line) => (lines.has(line.slice(0, -1)) ? '\0' + line + ' \n' : line));
    },
});

// Showdown has set code aside and built the links. Leave their attributes alone.
// Underline mode would otherwise escape single underscores along with double ones.
converter.listen('underline.before', (_, text) =>
    text.replace(/<[^<>]*>|[^<]+/g, (span) =>
        span.startsWith('<')
            ? span
            : span
                  .replace(/\b_(?!_)(.+?)(?<!_)_\b/g, '<em>$1</em>')
                  .replace(/".*?"|“.*?”|«.*?»|「.*?」|『.*?』|＂.*?＂/g, '<q>$&</q>'),
    ),
);

const messageTags = (
    'p br hr blockquote pre code kbd em i strong b u q s del sub sup mark a img ul ol li h1 h2 h3 h4 h5 h6 ' +
    'table thead tbody tfoot tr th td details summary div span ruby rt rp style'
).split(' ');

// Keep a card's style rules inside the message. Prefix its classes so a name
// such as "hidden" cannot pick up a utility from the application stylesheet.
function scopeStyles(body: Element) {
    for (const element of body.querySelectorAll('[class]')) {
        for (const name of Array.from(element.classList)) {
            if (!name.startsWith('custom-')) element.classList.replace(name, 'custom-' + name);
        }
    }
    for (const style of body.querySelectorAll('style')) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(style.textContent ?? '');
        const rules: string[] = [];
        for (const rule of sheet.cssRules) {
            if (!(rule instanceof CSSStyleRule)) continue;
            const selector = rule.selectorText.replace(/\.(?!custom-)([\w-]+)/g, '.custom-$1');
            for (const property of Array.from(rule.style)) {
                if (/url\(|:\/\//i.test(rule.style.getPropertyValue(property))) rule.style.removeProperty(property);
            }
            rules.push(selector + ' { ' + rule.style.cssText + ' }');
        }
        style.remove();
        if (rules.length) {
            style.textContent = '@scope { ' + rules.join('\n').replaceAll('</', '<\\/') + ' }';
            body.append(style);
        }
    }
}

export function renderMarkdown(text: string, exclusions = ''): string {
    converter.setOption('markdown_escape_strings', exclusions);
    return sanitizeMessage(converter.makeHtml(text).trim());
}

export function sanitizeMessage(html: string): string {
    const body = DOMPurify.sanitize(html, {
        RETURN_DOM: true,
        FORCE_BODY: true,
        ALLOWED_TAGS: messageTags,
        ALLOWED_ATTR: [
            'class',
            'href',
            'title',
            'src',
            'alt',
            'width',
            'height',
            'open',
            'start',
            'colspan',
            'rowspan',
        ],
        ALLOW_DATA_ATTR: false,
        ALLOW_ARIA_ATTR: false,
    });
    if (!body) return '';
    scopeStyles(body);
    for (const link of body.querySelectorAll('a')) {
        link.target = '_blank';
        link.rel = 'noopener';
    }
    // Keep the current interface's default of blocking external media.
    for (const image of body.querySelectorAll('img')) {
        const url = URL.parse(image.getAttribute('src') ?? '', location.href);
        if (url?.origin !== location.origin && url?.protocol !== 'data:') image.replaceWith(image.alt);
    }
    return body.innerHTML;
}
