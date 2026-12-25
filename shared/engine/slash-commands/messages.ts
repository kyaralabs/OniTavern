import { substituteParams } from '../macros/macro-system.ts';
import { isFalseBoolean, isTrueBoolean } from '../strings.ts';

export type Row = { name?: unknown; mes?: unknown; is_user?: unknown; is_system?: unknown; extra?: unknown };

/** Inclusive message IDs, either a single ID or a range such as 10-20. */
export function stringToRange(input: unknown, min: number, max: number) {
    const [first, last = first] = String(input).split('-');
    const start = parseInt(first, 10);
    const end = parseInt(last, 10);
    return start >= min && start <= end && end <= max ? { start, end } : null;
}

/** Negative depths count back from the end, including -0 for appending. */
export function messageIndex(at: unknown, length: number) {
    const index = Number(at);
    return index < 0 || Object.is(index, -0) ? length + index : index;
}

/**
 * /cut removes a range in order. Any assistant reply in it can become adjacent to
 * the tool calls before the range. Interactive deletion only considers the selected row.
 */
export function getMessageDeletionStartId(chat: Row[], id: number, deleteToolCalls: boolean = true, end: number = id) {
    if (!deleteToolCalls || !chat.slice(id, end + 1).some((row) => !row.is_user && !row.is_system)) return id;
    while (id > 0) {
        const previous = chat[id - 1];
        const extra = previous?.extra as { tool_invocations?: unknown };
        if (!previous?.is_system || !Array.isArray(extra?.tool_invocations)) break;
        id--;
    }
    return id;
}

export function removeMacros(text: string) {
    return (text ?? '').replace(/\{\{[\s\S]*?\}\}/gm, '').trim();
}

/** Legacy {{bias "text"}} uses Handlebars syntax independently of the prompt macro engine. */
export function messageBias(Handlebars: typeof import('handlebars'), text: string) {
    if (!text) return '';
    try {
        const instance = Handlebars.create();

        const matches: string[] = [];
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

export function characterAvatar(avatar: string | undefined, current: string | undefined) {
    if (avatar === current) return { force_avatar: undefined, original_avatar: undefined };
    if (!avatar || avatar === 'none') return { force_avatar: 'img/ai4.png', original_avatar: 'img/ai4.png' };
    return { force_avatar: '/thumbnail?type=avatar&file=' + encodeURIComponent(avatar), original_avatar: avatar };
}

export const systemAvatar = 'img/five.png';
export const commentName = 'Note';
export const narratorName = 'System';

export function manualMessage(
    kind: 'sys' | 'comment' | 'sendas',
    name: string,
    text: string,
    compact: boolean,
    bias: string = '',
    avatar?: ReturnType<typeof characterAvatar>,
) {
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

export function manualSwipe(bias: string) {
    return {
        send_date: new Date().toISOString(),
        gen_started: null,
        gen_finished: null,
        extra: { bias, gen_id: Date.now(), api: 'manual', model: 'slash command' },
    };
}

function messageExtra(row: Row) {
    return row.extra as { type?: unknown };
}

export function messageRole(row: Row, input: unknown) {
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

export function getMessages(
    chat: Row[],
    args: Record<string, unknown>,
    value: unknown,
    t: (strings: TemplateStringsArray, ...values: unknown[]) => string = String.raw,
) {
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
