import { toast } from 'svelte-sonner';
import { substituteParams } from '#shared/macros/macro-system.js';
import type { NamedArguments } from '#shared/slash-commands/SlashCommand.js';
import { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.js';
import { SlashCommandScope } from '#shared/slash-commands/SlashCommandScope.js';
import type { CommandHost } from './command-host.ts';
import type { prepareCommands } from './commands.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import type { Connection } from './connection.svelte.ts';
import type { generationCommands } from './generation-commands.ts';
import { findQuickReply } from './quick-reply-commands.ts';
import { triggered, type QuickEvent, type QuickTask } from './quick-events.ts';
import { quickExtension, type QuickReplyAction } from './quick-replies.ts';

export function quickExecution(
    host: CommandHost,
    connection: Connection,
    chat: ChatSession,
    run: ReturnType<typeof prepareCommands>,
    generation: ReturnType<typeof generationCommands>,
) {
    const stack = host.autoStack;
    if (connection.extensionsEnabled && quickExtension(host.settings)) {
        run.replies.run = (name, args) =>
            execute(findQuickReply(name, connection, chat, chat.view?.target.avatar), args);
    }

    async function execute(
        action: QuickReplyAction,
        args?: NamedArguments,
        source: 'index' | 'trigger' | 'click' = 'index',
    ) {
        const { set, reply, message = reply.message } = action;
        if (!message) return '';
        const draft = chat.draft;
        const text =
            source !== 'trigger' && !args && set.injectInput && draft
                ? set.placeBeforeInput
                    ? message + ' ' + draft
                    : draft + ' ' + message
                : message + ' ';
        if (!set.disableSend && text.startsWith('/')) {
            const closure = run.parse(text);
            closure.source = set.name + '.' + reply.label;
            // Each reply gets its own argument scope. /qr by index calls the raw
            // handler, whereas /run, clicks and triggers supply the wildcard.
            const scope = new SlashCommandScope();
            for (const [key, value] of Object.entries(args ?? {})) {
                if (key.startsWith('_') || key === 'isAutoExecute' || value === undefined) continue;
                scope.setMacro('arg::' + key, value instanceof SlashCommandClosure ? value : String(value));
            }
            if (source === 'trigger' || args || (source === 'click' && action.message === undefined))
                scope.setMacro('arg::*', '');
            closure.scope.parent = scope;
            const result = await closure.execute();
            run.checkMacros();
            return result.pipe ?? '';
        }
        host.setInput(substituteParams(text));
        if (!set.disableSend) await generation.composer('normal');
        return '';
    }

    async function automate(event: QuickEvent) {
        if (stack.at(-1)) return;
        for (const action of triggered(connection, event, chat)) {
            if (host.signal.aborted || !chat.view) break;
            stack.push(action.reply.preventAutoExecute);
            try {
                host.resume();
                await execute(action, undefined, 'trigger');
            } catch (error) {
                if (!host.signal.aborted) toast.error(error instanceof Error ? error.message : 'Quick Reply failed.');
            } finally {
                stack.pop();
            }
        }
    }

    async function start(task: QuickTask) {
        if ('events' in task) {
            for (const event of task.events) await automate(event);
        } else if ('type' in task) await generation.composer(task.type, task.forced);
        else await execute(task, undefined, 'click');
    }
    return { execute, automate, start };
}
