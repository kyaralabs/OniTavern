import { getChatCompletionModel, type ProviderModel } from '#shared/chat-completion-models.js';
import { requestChatCompletion } from '#shared/chat-completion-request.js';
import { continuationPrefix } from '#shared/generation.js';
import { regex_placement } from '#shared/regex.js';
import { escapeRegex, trimToEndSentence } from '#shared/strings.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { sendCompletion } from './api.ts';
import type { ChatRows } from './chat.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import { beginMacros } from './chat-macros.ts';
import { groupContext, groupStart, speakers, speakerFields } from './group-turn.ts';
import {
    userMessage,
    buildTurn,
    buildRawTurn,
    buildTestTurn,
    type CommandGeneration,
    type GenerationType,
    type RawGeneration,
} from './solo-prompt.ts';
import { completionSettings, fields, soloChat, string, type Fields, type Solo } from './solo.ts';
import { loadLore } from './lore.ts';
import { connectionProblem } from './providers.ts';
import { readCompletion, splitReasoning } from './reasoning.ts';
import { uploadAttachments } from './upload.ts';
import { syncSwipe } from './swipes.ts';
import { executeTools, supportsTools, toolCalls, toolMessage } from './tool-calling.ts';
import { latestSummary } from './summary.ts';

type Turn = Awaited<ReturnType<typeof buildTurn>>;
export type PreparedChat = Awaited<ReturnType<typeof prepareChat>>;
export type { CommandGeneration, RawGeneration };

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

async function request(
    solo: Pick<Solo, 'settings' | 'power' | 'models'>,
    turn: Turn | Awaited<ReturnType<typeof buildTestTurn>>,
    signal: AbortSignal,
    depth = 0,
) {
    const { settings, power } = solo;
    const { parameters, promptParts, counter } = turn;
    const tools = supportsTools(solo);
    return requestChatCompletion(
        parameters,
        { type: turn.type, signal, itemized: null, depth },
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
            isToolCallingSupported: () => tools,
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

export async function testReply(saved: Settings, models: ProviderModel[] | null, signal: AbortSignal) {
    signal.throwIfAborted();
    const problem = connectionProblem(saved);
    if (problem) throw new Error(problem);
    const completion = completionSettings(saved, models);
    const result = await request(completion, await buildTestTurn(completion), signal);
    if (typeof result === 'function' || !readCompletion(result, completion.settings).text) {
        throw new Error('The provider returned an empty reply.');
    }
}

function cleanReply(solo: Solo, turn: Pick<Turn, 'type' | 'stops' | 'bias'>, text: string, trimNames = true) {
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
    const impersonate = turn.type === 'impersonate';
    text = regex.getRegexedString(text, impersonate ? regex_placement.USER_INPUT : regex_placement.AI_OUTPUT);
    if (power.collapse_newlines) text = text.replace(/\n+/g, '\n');
    text = text.replace(/[^\S\r\n]+$/gm, '');
    const other = impersonate ? name2 : name1;
    if (trimNames && !(impersonate ? power.allow_name2_display : power.allow_name1_display)) {
        if (text.startsWith(other + ':')) return '';
        text = text.split('\n' + other + ':')[0];
    }
    text = text.split('<|endoftext|>')[0];
    if (solo.groupContext && !power.disable_group_trimming) {
        for (const { name } of solo.groupContext.members) {
            if (name !== name2) text = text.split(new RegExp('(^|\\n)' + escapeRegex(name) + ':'))[0];
        }
    }
    if (!power.allow_name2_display)
        text = text.replace(new RegExp('(^|\\n)' + escapeRegex(name2) + ':\\s*', 'g'), '$1');
    if (impersonate) {
        text = text.trim();
        if (!power.allow_name1_display && text.startsWith(name1 + ':')) text = text.slice(name1.length + 1).trimStart();
    }
    if (power.auto_fix_generated_markdown !== false) {
        text = text.replace(/([*_]{1,2})([\s\S]*?)\1/g, (match) =>
            match.replace(/([*_])[^\S\r\n]+|[^\S\r\n]+([*_])/g, '$1$2'),
        );
    }
    return text;
}

// Set the limit before budgeting the prompt, without changing another command's settings.
function withLength(solo: Solo, length = 0): Solo {
    return length > 0 ? { ...solo, settings: { ...solo.settings, openai_max_tokens: length } } : solo;
}

async function quietReply(
    solo: Solo,
    turn: Turn | Awaited<ReturnType<typeof buildRawTurn>>,
    signal: AbortSignal,
    trimNames = true,
) {
    signal.throwIfAborted();
    const result = await request(solo, turn, signal);
    signal.throwIfAborted();
    if (typeof result === 'function') throw new Error('Unexpected stream for a quiet request.');
    const text = cleanReply(solo, turn, readCompletion(result, solo.settings).text, trimNames);
    return solo.power.trim_spaces === false ? text : text.trim();
}

export async function quietGeneration(
    solo: Solo,
    saved: Settings,
    messages: ChatRows,
    file: string,
    worldNames: string[],
    signal: AbortSignal,
    options: CommandGeneration,
) {
    solo = withLength(solo, options.length);
    const lore = await loadLore(solo, saved, worldNames, signal);
    signal.throwIfAborted();
    const turn = await buildTurn({
        solo,
        chat: messages,
        file,
        text: '',
        lore,
        type: 'quiet',
        draft: '',
        uploads: await uploadAttachments([], solo.name2, signal),
        signal,
        options,
    });
    let text = await quietReply(solo, turn, signal);
    if (options.trim || (options.quietToLoud && solo.power.trim_sentences)) text = trimToEndSentence(text);
    return splitReasoning(solo.power, text)?.content ?? text;
}

export async function rawGeneration(solo: Solo, signal: AbortSignal, options: RawGeneration) {
    signal.throwIfAborted();
    solo = withLength(solo, options.length);
    const text = await quietReply(solo, await buildRawTurn(solo, options), signal, options.trim);
    if (!text) throw new Error('No message generated');
    return text;
}

function appendAlternatives(row: ReturnType<typeof syncSwipe>, alternatives: string[], solo: Solo, turn: Turn) {
    const { send_date, gen_started, gen_finished, extra: primary } = row.swipe_info[row.swipe_id];
    const { api, model, gen_id, reasoning_duration } = fields(primary);
    for (const raw of alternatives) {
        const cleaned = cleanReply(solo, turn, raw);
        const parsed = splitReasoning(solo.power, cleaned);
        let text = parsed?.content ?? cleaned;
        // The current page keeps incomplete sentences in streamed alternatives.
        if (!turn.parameters.stream && solo.power.trim_sentences) text = trimToEndSentence(text, true);
        if (solo.power.trim_spaces !== false) text = text.trim();
        if (!text && !parsed?.reasoning) continue;

        // Only the primary choice has native reasoning and a token count.
        const extra: Fields = { api, model, gen_id };
        if (parsed) {
            text = solo.regex.getRegexedString(text, regex_placement.REASONING);
            extra.reasoning = parsed.reasoning;
            extra.reasoning_type = 'parsed';
            extra.reasoning_duration = reasoning_duration;
        }
        row.swipe_info[row.swipes.length] = { send_date, gen_started, gen_finished, extra };
        row.swipes.push(text);
    }
}

export async function prepareChat(
    avatar: string,
    saved: Settings,
    metadata: Fields,
    messages: ChatRows,
    signal: AbortSignal,
    file: string,
    worldNames: string[],
    session: Pick<ChatSession, 'group' | 'displaySpeakers' | 'speaker'>,
    models: ProviderModel[] | null,
) {
    const context = session.group ? await groupContext(session.group, signal) : undefined;
    const load = (id: string, signal: AbortSignal) => soloChat(id, saved, metadata, signal, context, models);
    const first = await load(context?.members[0]?.avatar ?? avatar, signal);
    return {
        first,
        members: context?.members,
        async generate(
            type: GenerationType,
            draft: string,
            files: readonly File[],
            signal: AbortSignal,
            save: (kind: 'user' | 'reply', sent?: string) => Promise<void>,
            update: (draft?: string, index?: number) => void,
            forced?: string,
            options?: CommandGeneration,
        ) {
            const input = type === 'normal' || type === 'continue' ? draft : '';
            if (/\{\{bias\s/i.test(input)) throw new Error('Use the current interface for inline bias.');
            const quick = options?.quick;
            const start =
                type === 'regenerate' && messages.length && !messages.at(-1)?.is_user
                    ? context
                        ? groupStart(messages)
                        : messages.length - 1
                    : messages.length;
            // Keep the original reply until replacement output arrives. A script
            // may append rows in the meantime, so truncating the tail would lose them.
            const replaced = new Set(messages.slice(start));
            function commitReplacement() {
                if (!replaced.size) return;
                for (let i = messages.length - 1; i >= 0; i--) {
                    if (replaced.has(messages[i])) messages.splice(i, 1);
                }
                replaced.clear();
            }
            const queue = context ? speakers(context, messages.slice(0, start), type, input, forced) : [first.card];
            async function sendUser(manual: Solo, text: string, attachments: readonly File[], sent: string) {
                const uploads = await uploadAttachments(attachments, manual.name2, signal);
                signal.throwIfAborted();
                const sender = { ...manual, metadata: structuredClone(metadata) };
                const { counter, checkMacros } = beginMacros(sender, messages, file, type, {}, sent);
                const row = userMessage(sender, text, uploads, counter);
                checkMacros();
                Object.assign(metadata, sender.metadata);
                commitReplacement();
                messages.push(row);
                if (context && manual.hasSpeaker) session.displaySpeakers.set(row, manual.card.avatar);
                await save('user', sent);
                await quick?.run('executeOnUser', manual.hasSpeaker ? manual.card : undefined);
                signal.throwIfAborted();
            }
            if (!queue.length) {
                if (!input && !files.length) throw new Error('Choose a group member to reply.');
                return sendUser(await load('', signal), input, files, input);
            }

            const batch = Date.now();
            if (context && type === 'regenerate') type = 'normal';
            for (const [i, card] of queue.entries()) {
                signal.throwIfAborted();
                let text = i ? '' : input;
                if (context) {
                    session.speaker = card.name;
                    await quick?.run('executeOnGroupMemberDraft', card);
                    await quick?.run('executeBeforeGeneration', card);
                    // A previous speaker's triggers can prepare the next message.
                    // Leave anything the user typed during generation in the composer.
                    if (type === 'normal' || type === 'continue') text = quick?.takeInput() ?? text;
                }
                const solo = card === first.card ? first : await load(card.avatar, signal);
                const replied = await respond(solo, i, text, type);
                if (replied && type !== 'impersonate' && messages.at(-1)?.mes !== '...')
                    await quick?.run('executeOnAi', card);
                // Don't let a provider error or Stop lose an earlier speaker's answer.
                if (i + 1 < queue.length) await save('reply');
            }

            async function respond(
                solo: Solo,
                i: number,
                text: string,
                type: GenerationType,
                depth = 0,
            ): Promise<boolean> {
                const pendingFiles = i || depth ? [] : files;
                // A user-message script can change variables, injections and even
                // the history itself. Run it before taking the prompt snapshot.
                const fallback = type === 'normal' && !pendingFiles.length ? solo.settings.send_if_empty.trim() : '';
                const sent = !depth && quick?.beforeUserPrompt && !!(text || fallback || pendingFiles.length);
                if (sent) {
                    await sendUser(solo, text || fallback, pendingFiles, text);
                    text = '';
                }
                const current = quick?.settings() ?? options?.tools?.settings() ?? saved;
                if (quick || depth) solo = await soloChat(solo.card, current, metadata, signal, context, models);
                // Only the prompt sees a removed reply or a provisional swipe. Keep the saved
                // message intact until the provider actually returns replacement text.
                const next = quick || options?.tools ? metadata : structuredClone(metadata);
                const history = (replaced.size ? messages.filter((row) => !replaced.has(row)) : messages).map(
                    (row) => ({ ...row }),
                );
                const last = messages.at(-1);
                const swipe = type === 'swipe' && last ? syncSwipe(last) : undefined;
                if (swipe && !depth) swipe.swipe_id = swipe.swipes.length;
                if (swipe) history[history.length - 1] = swipe;

                // Fetch lore before binding the shared macro registry. A late response must never
                // expand macros in a different chat after a switch.
                const lore = await loadLore(solo, current, worldNames, signal);
                signal.throwIfAborted();
                const attachments = await uploadAttachments(sent ? [] : pendingFiles, solo.name2, signal);
                const turn = await buildTurn({
                    solo: { ...solo, metadata: next },
                    saved: current,
                    source: metadata,
                    // Regenerate omits the last reply from history, but keeps
                    // the summary attached to the preceding message.
                    summary: latestSummary(messages).value,
                    chat: history,
                    file,
                    text,
                    lore,
                    type,
                    draft: text || i || sent || depth ? '' : draft,
                    uploads: attachments,
                    signal,
                    options: sent || depth ? { ...options, sent: true, depth } : options,
                });
                signal.throwIfAborted();
                if (turn.user) {
                    Object.assign(metadata, next);
                    commitReplacement();
                    messages.push(turn.user);
                    if (context) session.displaySpeakers.set(turn.user, solo.card.avatar);
                    await save('user', text);
                    signal.throwIfAborted();
                }

                let index = history.length - 1;
                const original = type === 'continue' ? messages[index] : undefined;
                const previous = string(fields(original?.extra).reasoning);
                const continuing = !turn.continueText && !!previous && previous !== '\u200B';
                const started = Date.now();
                const gen_started = new Date(started).toISOString();
                const result = await request(solo, turn, signal, depth);
                let callData: unknown = result;
                const streaming = typeof result === 'function';
                const model = getChatCompletionModel(solo.settings);
                const hidden = /^(?:gpt-4\.5|o[13]|gemini-2\.0-(?:flash-thinking|pro)-exp)/.test(model ?? '');
                let duration: number | undefined;
                let output = '';
                let native = '';
                let signature = '';
                let alternatives: string[] = [];
                let published = false;
                function show(finished: boolean, calling = false) {
                    const text = cleanReply(solo, turn, output);
                    const parsed = native ? undefined : splitReasoning(solo.power, text, { streaming, continuing });
                    // A period inside the thought must never cut off the answer. Stop keeps partial sentences.
                    let chunk = parsed?.content ?? text;
                    if (finished && solo.power.trim_sentences) chunk = trimToEndSentence(chunk, true);
                    if (solo.power.trim_spaces !== false) chunk = chunk.trim();
                    let reasoning = solo.regex.getRegexedString(parsed?.reasoning ?? native, regex_placement.REASONING);
                    if (!parsed && solo.power.trim_spaces !== false) reasoning = reasoning.trim();
                    if (!chunk && (!reasoning || type === 'impersonate') && !(calling && swipe)) return;
                    if (!published) {
                        if (!turn.user) Object.assign(metadata, next);
                        commitReplacement();
                        if (type !== 'swipe' && type !== 'continue') index = messages.length;
                        published = true;
                    }
                    if (type === 'impersonate') {
                        update(chunk);
                        return;
                    }
                    const mes =
                        turn.continueText && chunk
                            ? continuationPrefix(turn.continueText, solo.settings.continue_postfix) + chunk
                            : turn.continueText || chunk;
                    const extra: Fields = {
                        ...fields(original?.extra),
                        api: solo.settings.chat_completion_source,
                        model,
                    };
                    if (swipe && depth) extra.swipe_tool_calls = fields(last?.extra).swipe_tool_calls;
                    if (context && !original) extra.gen_id = (swipe && fields(last?.extra).gen_id) ?? batch;
                    if (chunk) delete extra.display_text;
                    if (reasoning) {
                        delete extra.reasoning_display_text;
                        if (parsed) extra.reasoning_type = 'parsed';
                        else if (streaming) extra.reasoning_type = 'model';
                    }
                    // Apply the regex only to new text. The prior thought may already have a translation.
                    extra.reasoning =
                        (parsed && previous && reasoning
                            ? continuationPrefix(previous, solo.settings.continue_postfix)
                            : previous) + reasoning;
                    if (streaming && (reasoning || (hidden && !previous))) {
                        const elapsed = Date.now() - started;
                        if (chunk) duration ??= elapsed;
                        extra.reasoning_duration = duration ?? elapsed;
                    } else if (!original) extra.reasoning_duration = null;
                    extra.reasoning_signature = signature;
                    if (solo.power.message_token_count_enabled) {
                        extra.token_count = turn.counter.getTokenCount(extra.reasoning + mes);
                    }
                    const base = original ?? swipe ?? { name: solo.name2, is_user: false };
                    const row = syncSwipe({
                        ...base,
                        ...(context && !original ? speakerFields(solo.card) : {}),
                        mes,
                        send_date: gen_started,
                        gen_started,
                        gen_finished: new Date().toISOString(),
                        extra,
                    });
                    if (finished && alternatives.length) appendAlternatives(row, alternatives, solo, turn);
                    messages[index] = row;
                    if (context) session.displaySpeakers.set(row, solo.card.avatar);
                    update(undefined, index);
                }
                if (streaming) {
                    for await (const frame of result()) {
                        signal.throwIfAborted();
                        callData = frame.toolCalls;
                        output = frame.text;
                        native = frame.state.reasoning;
                        signature = frame.state.signature;
                        alternatives = frame.swipes;
                        show(false);
                    }
                } else {
                    ({ text: output, reasoning: native, signature } = readCompletion(result, solo.settings));
                    if (type !== 'continue' && type !== 'impersonate' && Array.isArray(result.choices)) {
                        alternatives = result.choices
                            .slice(1)
                            .map((choice) => readCompletion({ choices: [choice] }, solo.settings).text);
                    }
                }
                signal.throwIfAborted();
                const calls = turn.canPerformToolCalls ? toolCalls(callData) : [];
                show(true, !!calls.length);
                if (!calls.length) {
                    // As on the current page, the final request still includes the definitions.
                    // Enforce the saved limit on execution without changing the provider request.
                    if (!published && depth >= solo.settings.tool_call_recurse_limit && toolCalls(callData).length)
                        throw new Error('The model requested another tool call after reaching the round limit.');
                    if (!published) throw new Error('The provider returned an empty reply.');
                    return true;
                }

                // Preserve intermediate text and thoughts, but not a streaming placeholder.
                if (!swipe && published && messages[index].mes === '...' && !fields(messages[index].extra).reasoning) {
                    messages.splice(index, 1);
                    update();
                }
                const owner = swipe && messages[index];
                const reasoning = native && published ? string(fields(messages[index]?.extra).reasoning) : '';
                const invocations = await executeTools(calls, reasoning, signal, options?.tools?.run(solo.card));
                if (options?.tools && !options.tools.active())
                    throw new Error('Stopped generation after switching chats.');
                if (!invocations.length) return false;
                const api = solo.settings.chat_completion_source;
                if (owner) {
                    if (owner !== messages[index]) throw new Error('The tool changed the swipe being generated.');
                    const extra = fields(owner.extra);
                    const prior = Array.isArray(extra.swipe_tool_calls) ? extra.swipe_tool_calls : [];
                    const call = {
                        text: owner.mes === '...' ? '' : owner.mes,
                        tool_invocations: invocations,
                        api,
                        model,
                    };
                    const row = syncSwipe({ ...owner, extra: { ...extra, swipe_tool_calls: [...prior, call] } });
                    messages[index] = row;
                    if (context) session.displaySpeakers.set(row, solo.card.avatar);
                } else {
                    if (!published && !turn.user) Object.assign(metadata, next);
                    commitReplacement();
                    index = messages.push(toolMessage(invocations, api, model)) - 1;
                }
                update(undefined, index);
                // A failed follow-up or Stop must not lose a tool result or replay its action.
                await save('reply');
                signal.throwIfAborted();
                // A tool can itself append messages. Never overwrite one as a new swipe.
                if (owner && index !== messages.length - 1)
                    throw new Error('The tool added a message after this swipe.');
                return respond(solo, i, '', swipe ? 'swipe' : 'normal', depth + 1);
            }
        },
    };
}
