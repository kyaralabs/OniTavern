import { requestChatCompletion } from '#shared/chat-completion-request.js';
import { regex_placement } from '#shared/regex.js';
import { joinTextParts } from '#shared/streaming-reply.js';
import { escapeRegex } from '#shared/strings.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { sendCompletion } from './api.ts';
import type { ChatRows } from './chat.ts';
import { buildTurn } from './solo-prompt.ts';
import { fields, soloChat, string, type Fields, type Solo } from './solo.ts';
import { loadLore } from './lore.ts';

type Turn = Awaited<ReturnType<typeof buildTurn>>;
export type PreparedChat = Awaited<ReturnType<typeof prepareChat>>;

function providerError(data: unknown, response: Response) {
    const body = fields(data);
    const error = body.error ?? fields(body.detail).error;
    return (
        string(error) ||
        string(fields(error).message) ||
        string(body.message) ||
        string(body.detail) ||
        string(data) ||
        response.statusText ||
        'The provider could not complete this request.'
    );
}

async function request({ settings, power }: Solo, turn: Turn, signal: AbortSignal) {
    const { parameters, promptParts, counter } = turn;
    return requestChatCompletion(
        parameters,
        { type: 'normal', signal, itemized: null, depth: 0 },
        {
            settings,
            promptParts,
            requestTokens: counter.requestTokens,
            trackPromptUsage: counter.trackPromptUsage,
            pacing: {
                powerUser: {
                    smooth_streaming: Boolean(power.smooth_streaming),
                    smooth_streaming_speed: Number(power.smooth_streaming_speed ?? 50),
                    smooth_streaming_no_think: Boolean(power.smooth_streaming_no_think),
                },
                hasFocus: () => document.hasFocus(),
                delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
            },
            send: sendCompletion,
            getChatCompletionErrorMessage: providerError,
            isDataURL: (url) => url.startsWith('data:'),
            isToolCallingSupported: () => false,
            // Keep learned token estimates for this session without rewriting the settings file.
            saveSettingsDebounced: () => {},
            checkQuotaError: () => {},
            checkModerationError: () => {},
            onRetry: () => {},
            onError: () => {},
            onLogprobs: () => {},
        },
    );
}

function cleanReply(solo: Solo, turn: Turn, text: string, finished: boolean) {
    if (!text) return '';
    const { power, regex, name1, name2 } = solo;
    text = turn.bias + text;
    for (const stop of turn.stops) {
        for (let i = stop.length; i > 0; i--) {
            if (text.endsWith(stop.slice(0, i))) {
                text = text.slice(0, -i);
                break;
            }
        }
    }
    text = regex.getRegexedString(text, regex_placement.AI_OUTPUT);
    if (power.collapse_newlines) text = text.replace(/\n+/g, '\n');
    text = text.replace(/[^\S\r\n]+$/gm, '');
    if (!power.allow_name1_display) {
        if (text.startsWith(name1 + ':')) return '';
        text = text.split('\n' + name1 + ':')[0];
    }
    text = text.split('<|endoftext|>')[0];
    if (!power.allow_name2_display)
        text = text.replace(new RegExp('(^|\\n)' + escapeRegex(name2) + ':\\s*', 'g'), '$1');
    if (power.auto_fix_generated_markdown !== false) {
        text = text.replace(/([*_]{1,2})([\s\S]*?)\1/g, (match) =>
            match.replace(/([*_])[^\S\r\n]+|[^\S\r\n]+([*_])/g, '$1$2'),
        );
    }
    // Keep an incomplete sentence when the user explicitly stops a reply.
    if (finished && power.trim_sentences) {
        const end = /[.!?*")}\x60\]$。！？”）】’」_\p{Emoji_Presentation}\p{Extended_Pictographic}]/u;
        const chars = Array.from(text);
        for (let i = chars.length - 1; i >= 0; i--) {
            if (!end.test(chars[i])) continue;
            const spaced =
                i && /\s/.test(chars[i - 1]) && !/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/u.test(chars[i]);
            text = chars
                .slice(0, spaced ? i : i + 1)
                .join('')
                .trimEnd();
            break;
        }
    }
    return power.trim_spaces === false ? text : text.trim();
}

export async function prepareChat(
    avatar: string,
    saved: Settings,
    metadata: Fields,
    messages: ChatRows,
    signal: AbortSignal,
    file: string,
    worldNames: string[],
) {
    const solo = await soloChat(avatar, saved, metadata, messages, signal);
    return {
        async send(
            text: string,
            signal: AbortSignal,
            update: (messages: ChatRows) => void,
            saveUser: () => Promise<void>,
        ) {
            if (text.trimStart().startsWith('/') || /\{\{bias\s/i.test(text)) {
                throw new Error('Use the current interface for commands or inline bias.');
            }
            // Expand macros on a private copy. A cancelled or failed build must
            // not leave half a turn or variable edits in the live transcript.
            const next = structuredClone(metadata);
            const history = messages.map((row) => ({ ...row }));
            // Fetch lore before binding the shared macro registry. A late response must never
            // expand macros in a different chat after a switch.
            const lore = await loadLore(solo, saved, worldNames, signal);
            signal.throwIfAborted();
            const turn = await buildTurn({ ...solo, metadata: next }, history, file, text, lore);
            signal.throwIfAborted();
            Object.assign(metadata, next);
            messages.push(turn.user);
            update(messages);
            await saveUser();
            signal.throwIfAborted();

            const index = messages.length;
            const gen_started = new Date().toISOString();
            const result = await request(solo, turn, signal);
            let output = '';
            let reasoning = '';
            let signature = '';
            function show(finished: boolean) {
                const mes = cleanReply(solo, turn, output, finished);
                if (!mes && !reasoning) return;
                const extra = {
                    api: 'custom',
                    model: solo.settings.custom_model,
                    reasoning,
                    reasoning_duration: null,
                    reasoning_signature: signature,
                    token_count: solo.power.message_token_count_enabled
                        ? turn.counter.getTokenCount(reasoning + mes)
                        : undefined,
                };
                const gen_finished = new Date().toISOString();
                const info = { send_date: gen_started, gen_started, gen_finished, extra };
                messages[index] = {
                    name: solo.name2,
                    is_user: false,
                    mes,
                    ...info,
                    swipe_id: 0,
                    swipes: [mes],
                    swipe_info: [info],
                };
                update(messages);
            }
            if (typeof result === 'function') {
                for await (const frame of result()) {
                    signal.throwIfAborted();
                    output = frame.text;
                    reasoning = frame.state.reasoning;
                    signature = frame.state.signature;
                    show(false);
                }
            } else {
                const choice = fields(Array.isArray(result.choices) ? result.choices[0] : null);
                const message = fields(choice.message);
                const content = message.content ?? choice.text;
                output = Array.isArray(content) ? joinTextParts(content) : string(content);
                if (solo.settings.show_thoughts) reasoning = string(message.reasoning ?? message.reasoning_content);
            }
            signal.throwIfAborted();
            show(true);
            if (!messages[index]) throw new Error('The provider returned an empty reply.');
        },
    };
}
