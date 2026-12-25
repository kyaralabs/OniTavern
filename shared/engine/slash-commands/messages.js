import { substituteParams } from '../macros/macro-system.js';
import { isFalseBoolean, isTrueBoolean } from '../strings.js';

/** @typedef {{name?:unknown, mes?:unknown, is_user?:unknown, is_system?:unknown, extra?:unknown}} Row */

/** Inclusive message IDs, either a single ID or a range such as 10-20.
 * @param {unknown} input
 * @param {number} min
 * @param {number} max
 */
export function stringToRange(input, min, max) {
    const [first, last = first] = String(input).split('-');
    const start = parseInt(first, 10);
    const end = parseInt(last, 10);
    return start >= min && start <= end && end <= max ? { start, end } : null;
}

/** Negative depths count back from the end, including -0 for appending.
 * @param {unknown} at
 * @param {number} length
 */
export function messageIndex(at, length) {
    const index = Number(at);
    return index < 0 || Object.is(index, -0) ? length + index : index;
}

/** /cut removes a range in order. Any assistant reply in it can become adjacent to
 * the tool calls before the range. Interactive deletion only considers the selected row.
 * @param {Row[]} chat
 * @param {number} id
 * @param {boolean} [deleteToolCalls]
 * @param {number} [end]
 */
export function getMessageDeletionStartId(chat, id, deleteToolCalls = true, end = id) {
    if (!deleteToolCalls || !chat.slice(id, end + 1).some((row) => !row.is_user && !row.is_system)) return id;
    while (id > 0) {
        const previous = chat[id - 1];
        const extra = /** @type {{tool_invocations?:unknown}} */ (previous?.extra);
        if (!previous?.is_system || !Array.isArray(extra?.tool_invocations)) break;
        id--;
    }
    return id;
}

/** @param {string} text */
export function removeMacros(text) {
    return (text ?? '').replace(/\{\{[\s\S]*?\}\}/gm, '').trim();
}

/** Legacy {{bias "text"}} uses Handlebars syntax independently of the prompt macro engine.
 * @param {typeof import('handlebars')} Handlebars
 * @param {string} text
 */
export function messageBias(Handlebars, text) {
    if (!text) return '';
    try {
        const instance = Handlebars.create();
        /** @type {string[]} */
        const matches = [];
        instance.registerHelper('bias', (value) => {
            matches.push(value);
            return '';
        });
        instance.compile(text)({});
        return matches.length ? ' ' + matches.join(' ') : '';
    } catch {
        return '';
    }
}

/** @param {string | undefined} avatar @param {string | undefined} current */
export function characterAvatar(avatar, current) {
    if (avatar === current) return { force_avatar: undefined, original_avatar: undefined };
    if (!avatar || avatar === 'none') return { force_avatar: 'img/ai4.png', original_avatar: 'img/ai4.png' };
    return { force_avatar: '/thumbnail?type=avatar&file=' + encodeURIComponent(avatar), original_avatar: avatar };
}

export const systemAvatar = 'img/five.png';
export const commentName = 'Note';
export const narratorName = 'System';

/** @param {'sys'|'comment'|'sendas'} kind
 * @param {string} name
 * @param {string} text
 * @param {boolean} compact
 * @param {string} [bias]
 * @param {ReturnType<typeof characterAvatar>} [avatar]
 */
export function manualMessage(kind, name, text, compact, bias = '', avatar) {
    const comment = kind === 'comment';
    const row = {
        name,
        is_user: false,
        // The empty string is intentional. Scripts see this field with return=object.
        is_system: comment || (bias && !removeMacros(text).length),
        send_date: new Date().toISOString(),
        mes: substituteParams(kind === 'sendas' ? text : text.trim()),
        ...(avatar ?? { force_avatar: comment ? 'img/quill.png' : systemAvatar }),
        extra: {
            ...(kind === 'sendas' ? {} : { type: comment ? 'comment' : 'narrator' }),
            ...(comment ? {} : { bias: bias.trim() ? bias : null }),
            gen_id: Date.now(),
            isSmallSys: compact,
            api: 'manual',
            model: 'slash command',
        },
    };
    if (kind !== 'sendas') return row;
    return {
        ...row,
        swipe_id: 0,
        swipes: [row.mes],
        swipe_info: [{ send_date: row.send_date, gen_started: null, gen_finished: null, extra: { ...row.extra } }],
    };
}

/** @param {string} bias */
export function manualSwipe(bias) {
    return {
        send_date: new Date().toISOString(),
        gen_started: null,
        gen_finished: null,
        extra: { bias, gen_id: Date.now(), api: 'manual', model: 'slash command' },
    };
}

/** @param {Row} row */
function messageExtra(row) {
    return /** @type {{type?:unknown}} */ (row.extra);
}

/** @param {Row} row @param {unknown} input */
export function messageRole(row, input) {
    const role = String(input ?? '')
        .trim()
        .toLowerCase();
    if (!['user', 'assistant', 'system'].includes(role)) {
        return {
            changed: false,
            role: messageExtra(row)?.type === 'narrator' ? 'system' : row.is_user ? 'user' : 'assistant',
        };
    }
    // A row can initially share metadata with its stored swipe.
    const extra = { ...messageExtra(row) };
    if (role === 'system') extra.type = 'narrator';
    else delete extra.type;
    row.extra = extra;
    row.is_user = role === 'user';
    return { changed: true, role };
}

/** @param {Row[]} chat
 * @param {Record<string,unknown>} args
 * @param {unknown} value
 * @param {(strings:TemplateStringsArray, ...values:unknown[])=>string} [t]
 */
export function getMessages(chat, args, value, t = String.raw) {
    const range = stringToRange(value, 0, chat.length - 1);
    if (!range) return '';
    const { role } = args;
    if (role && role !== 'user' && role !== 'assistant' && role !== 'system') {
        throw new Error(t`Invalid role provided. Expected one of: system, assistant, user. Got: ${role}`);
    }
    const names = !isFalseBoolean(String(args.names));
    const hidden = isTrueBoolean(String(args.hidden));
    const messages = [];
    for (const row of chat.slice(range.start, range.end + 1)) {
        if (!row || (!hidden && row.is_system)) continue;
        const narrator = messageExtra(row)?.type === 'narrator';
        if (role && (narrator !== (role === 'system') || !!row.is_user !== (role === 'user'))) continue;
        messages.push(names ? `${row.name}: ${row.mes}` : row.mes);
    }
    return messages.join('\n\n');
}
