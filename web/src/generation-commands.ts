import Fuse from 'fuse.js';
import { toast } from 'svelte-sonner';
import { regex_placement } from '#shared/regex.js';
import { characterAvatar } from '#shared/slash-commands/messages.js';
import { returnCommandValue } from '#shared/slash-commands/returns.js';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.js';
import type { Character } from './characters.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import type { ToolRunner } from './tool-commands.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { prepareChat, quietGeneration, rawGeneration } from './generation.ts';
import { turnTriggers } from './quick-events.ts';
import { speakers } from './group-turn.ts';
import { sendCommandMessage } from './message-commands.ts';
import { fields, soloChat, string } from './solo.ts';
import type { GenerationType, CommandGeneration } from './solo-prompt.ts';
import { summaryCommand } from './summary-command.ts';
import { swipeIndex } from './swipes.ts';

function stopStrings(value: string) {
    if (value) {
        try {
            const list: unknown = JSON.parse(value);
            if (Array.isArray(list)) return list.filter((item): item is string => typeof item === 'string');
        } catch {
            // Like the original commands, ignore an invalid list.
        }
    }
    return [];
}

export function generationCommands(host: CommandHost, connection: Connection, chat: ChatSession, runTool: ToolRunner) {
    const { solo, messages, file, signal } = host;
    const { groupContext, metadata } = solo;
    const queue: ((signal: AbortSignal) => Promise<void>)[] = [];
    type Pending = { controller: AbortController; settled: Promise<void>; done: boolean; error?: unknown };
    let active: Pending | undefined;

    // The parser starts a group turn without a speaker. Bind character macros
    // for the active member only while their Quick Reply or tool script runs.
    async function withSpeaker<T>(speaker: Character | undefined, action: () => Promise<T>) {
        const original = { card: solo.card, name2: solo.name2, hasSpeaker: solo.hasSpeaker };
        const bind = speaker && (groupContext || speaker.avatar !== solo.card.avatar);
        if (bind) {
            Object.assign(solo, { card: speaker, name2: speaker.name, hasSpeaker: true });
            host.settingsChanged();
        }
        try {
            const result = await action();
            if (!chat.view) throw new Error('Stopped generation after switching chats.');
            return result;
        } finally {
            if (bind && chat.view) {
                Object.assign(solo, original);
                host.settingsChanged();
            }
        }
    }

    function automation(): CommandGeneration['quick'] {
        if (host.autoStack.at(-1)) return;
        const triggers = turnTriggers(connection, chat);
        if (!triggers) return;
        return {
            ...triggers,
            run: (event, speaker) => withSpeaker(speaker, () => host.automate(event)),
            settings: host.promptSettings,
            takeInput: host.takeInput,
        };
    }

    function member(value: string) {
        const members = groupContext?.members;
        if (!members || !value) return;
        const id = parseInt(value);
        return Number.isNaN(id)
            ? new Fuse(members, { keys: ['avatar', 'name'] }).search(value)[0]?.item.avatar
            : groupContext?.group.members?.[id];
    }

    async function quietPrompt(options: CommandGeneration, name = '') {
        const quick = automation();
        const named = groupContext && name ? await host.findCharacter(name) : undefined;
        const speaker = named ?? (groupContext ? speakers(groupContext, messages, 'quiet', '')[0] : solo.card);
        try {
            if (groupContext) await quick?.run('executeOnGroupMemberDraft', speaker);
            await quick?.run('executeBeforeGeneration', speaker);
            const settings = host.promptSettings();
            const context = await soloChat(speaker, settings, metadata, signal, groupContext, connection.models);
            const reply = await quietGeneration(context, settings, messages, file, connection.worldNames, signal, {
                ...options,
                quick,
            });
            host.changed();
            return reply;
        } finally {
            host.generationEnded();
            if (!signal.aborted) host.resume();
        }
    }

    async function quiet(kind: 'gen' | 'genraw' | 'sysgen', args: NamedArguments, prompt: string) {
        if (kind !== 'gen' && !prompt) return '';
        const resolve = (key: string) => (args[key] ? String(host.resolveVariable(String(args[key])) || '') : '');
        const length = Number(resolve('length')) || 0;
        const stop = stopStrings(resolve('stop'));
        let reply: string;
        try {
            if (kind === 'genraw') {
                const speaker = groupContext ? speakers(groupContext, messages, 'quiet', '')[0] : solo.card;
                const context = await soloChat(
                    speaker,
                    host.promptSettings(),
                    metadata,
                    signal,
                    groupContext,
                    connection.models,
                );
                return await rawGeneration(context, signal, {
                    prompt,
                    system: resolve('system'),
                    prefill: resolve('prefill'),
                    length,
                    trim: !isFalseBoolean(String(args.trim)),
                    stop,
                });
            }
            reply = await quietPrompt(
                {
                    quietPrompt: prompt,
                    quietToLoud: args.as === 'char',
                    length,
                    trim: isTrueBoolean(String(args.trim)),
                    stop,
                },
                kind === 'gen' ? string(args.name) : '',
            );
        } catch (error) {
            if (!signal.aborted) toast.error(error instanceof Error ? error.message : 'Could not generate text.');
            return '';
        } finally {
            if (kind === 'genraw' && !signal.aborted) host.resume();
        }
        if (kind === 'gen') return reply;
        const text = host.regex().getRegexedString(reply, regex_placement.SLASH_COMMAND);
        return sendCommandMessage(host, 'sys', args, text);
    }

    async function generate(
        type: GenerationType,
        value: string,
        signal: AbortSignal,
        guest?: Character,
        composer?: { forced?: string },
    ) {
        if (!groupContext) await automation()?.run('executeBeforeGeneration');
        const draft = composer ? chat.draft : '';
        const forced = composer ? composer.forced : type === 'normal' ? member(value) : undefined;
        const prompt = type === 'impersonate' || type === 'continue' ? value.trim() : '';
        const prepared = await prepareChat(
            guest?.avatar ?? solo.card.avatar,
            host.promptSettings(),
            metadata,
            messages,
            signal,
            file,
            connection.worldNames,
            chat,
            connection.models,
        );
        chat.writingDraft = type === 'impersonate';
        // Removing a previous answer may also shift rows appended by a trigger.
        let refreshAll = type === 'regenerate';
        function changed(index = messages.length - 1) {
            // A World Info action can add messages after the reply being continued or swiped.
            host.changed(!refreshAll && index === messages.length - 1);
            refreshAll = false;
        }
        try {
            await prepared.generate(
                type,
                draft,
                composer && (type === 'normal' || (type === 'continue' && draft)) ? host.files : [],
                signal,
                async (kind, sent) => {
                    if (kind === 'user') {
                        if (chat.draft === sent) chat.draft = '';
                        if (composer) host.files = [];
                    }
                    changed();
                    await host.saveChat();
                },
                (suggestion, index = messages.length - 1) => {
                    if (suggestion !== undefined) host.setInput(suggestion);
                    else {
                        const row = messages[index];
                        if (guest && row?.name === guest.name)
                            Object.assign(row, characterAvatar(guest.avatar, solo.card.avatar));
                        changed(index);
                    }
                },
                forced,
                {
                    quick: automation(),
                    tools: {
                        settings: host.promptSettings,
                        active: () => !!chat.view,
                        run: (speaker) => async (closure) => {
                            signal.throwIfAborted();
                            if (!chat.view) throw new Error('Stopped generation after switching chats.');
                            host.resume();
                            // Like a Quick Reply, this script runs inside the active generation.
                            // Waiting for that generation to finish would block its own result.
                            host.autoStack.push(true);
                            try {
                                return await withSpeaker(speaker, () => runTool(closure));
                            } finally {
                                host.autoStack.pop();
                            }
                        },
                    },
                    ...(prompt ? { quietPrompt: prompt, quietToLoud: true } : {}),
                },
            );
        } finally {
            chat.speaker = '';
            chat.writingDraft = false;
            host.generationEnded();
            if (!host.signal.aborted && chat.view) host.resume();
        }
    }

    async function composer(type: GenerationType, forced?: string) {
        if (!connection.active || connection.dirty || connection.modelProblem)
            throw new Error('Check your connection in AI before sending messages.');
        await generate(type, '', signal, undefined, { forced });
    }

    async function ask(args: NamedArguments, text: string) {
        if (groupContext || !args.name) {
            toast.warning(groupContext ? 'Cannot run /ask in a group chat.' : 'Choose a character to ask.');
            return '';
        }
        const guest = await host.findCharacter(String(args.name));
        if (!guest) {
            toast.error('Character not found.');
            return '';
        }
        // Keep the original writer, including on failure or Stop. Only the prompt and the reply use the guest card.
        if (text) {
            const question = host.regex().getRegexedString(text.trim(), regex_placement.SLASH_COMMAND);
            await sendCommandMessage(host, 'send', {}, question);
            await host.saveChat();
        }
        const start = messages.length;
        try {
            await generate('normal', '', signal, guest);
        } catch (error) {
            // A failed save or Stop aborts the script. Provider errors leave an empty pipe.
            signal.throwIfAborted();
            toast.error(error instanceof Error ? error.message : 'Could not generate a reply.');
            return '';
        }
        const row = messages.at(-1);
        if (messages.length <= start || !row || row.is_user || row.name !== guest.name) return '';
        return returnCommandValue(String(args.return ?? 'pipe'), row, string(row.mes), host.output);
    }

    async function drain(signal: AbortSignal) {
        while (queue.length && !signal.aborted) await queue.shift()?.(signal);
    }

    async function finish() {
        if (active && host.autoStack.length) return;
        if (active) {
            const pending = active;
            await pending.settled;
            active = undefined;
            if (pending.error) throw pending.error;
        }
        await drain(signal);
    }

    // Let a non-awaited turn run during /delay. Before another command can change the chat or use
    // its macros, join that turn. /stop can cancel it without stopping the rest of the script.
    function beforeCommand(name?: string) {
        // A trigger can run inside the turn we would otherwise wait for.
        if (host.autoStack.length) return;
        if (name === 'delay' && queue.length && !active) {
            const controller = new AbortController();
            const pending: Pending = {
                controller,
                done: false,
                settled: drain(AbortSignal.any([signal, controller.signal]))
                    .catch((error: unknown) => {
                        if (!controller.signal.aborted) pending.error = error;
                    })
                    .finally(() => {
                        pending.done = true;
                    }),
            };
            active = pending;
        } else if (active && name !== 'stop' && name !== 'loader-stop' && name !== 'delay') return finish();
    }

    async function stop() {
        if (!active) return String(!!queue.shift());
        const running = !active.done;
        active.controller.abort();
        await finish();
        return String(running);
    }

    function request(
        name: 'trigger' | 'continue' | 'regenerate' | 'impersonate' | 'swipe',
        aliases?: string[],
    ): SlashCommand {
        return {
            name,
            aliases,
            namedArgumentList: [],
            async callback(args, value) {
                // Non-waiting commands release the pipe immediately. Drain in order with the same chat writer.
                const turn = async (signal: AbortSignal) => {
                    const last = messages.at(-1);
                    if (!last && (name === 'swipe' || name === 'continue')) return;
                    if (name === 'swipe' && last) {
                        const count = Array.isArray(last.swipes) ? last.swipes.length : 1;
                        const extra = fields(last.extra);
                        const left = args.direction === 'left';
                        const id = left ? (swipeIndex(last) + count - 1) % count : swipeIndex(last) + 1;
                        const pristine = messages.length === 1 && !metadata.tainted;
                        const behavior =
                            extra.overswipe_behavior ??
                            (extra.isSmallSys || extra.swipeable === false
                                ? 'none'
                                : pristine || last.is_user || last.is_system
                                  ? 'loop'
                                  : 'regenerate');
                        if (id >= count && behavior === 'none') return;
                        if (id < count || behavior !== 'regenerate') {
                            if (count > 1) {
                                await chat.showSwipe(id % count);
                                if (!signal.aborted) host.resume();
                                await host.saveChat();
                            }
                            return;
                        }
                    }
                    await generate(name === 'trigger' ? 'normal' : name, String(value), signal);
                };
                if (host.autoStack.length) await turn(signal);
                else {
                    queue.push(turn);
                    if (isTrueBoolean(String(args.await))) await finish();
                }
                return '';
            },
        };
    }

    const { command, summarize } = summaryCommand(host, chat, connection, quietPrompt);
    const commands: SlashCommand[] = [
        command,
        ...(['gen', 'genraw', 'sysgen'] as const).map((name): SlashCommand => ({
            name,
            namedArgumentList: [],
            callback: (args, value) => quiet(name, args, String(value)),
        })),
        { name: 'ask', namedArgumentList: [], callback: (args, value) => ask(args, String(value)) },
        request('trigger'),
        request('continue', ['cont']),
        request('regenerate', ['regen']),
        request('impersonate', ['imp']),
        request('swipe'),
        { name: 'stop', aliases: ['generate-stop'], namedArgumentList: [], callback: stop },
    ];
    return { commands, finish, beforeCommand, stop, composer, summarize, quietPrompt };
}
