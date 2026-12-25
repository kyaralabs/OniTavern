import { toast } from 'svelte-sonner';
import { substituteParams } from '#shared/macros/macro-system.js';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isTrueBoolean } from '#shared/strings.js';
import type { ChatSession } from './chat-session.svelte.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { rawGeneration, type CommandGeneration } from './generation.ts';
import { splitReasoning } from './reasoning.ts';
import { fields, string } from './fields.ts';
import { summaryBudget } from './summary-budget.ts';
import { rawSummary, setSummary } from './summary.ts';

// Raw, non-blocking updates release the writer while the provider runs. Appends
// can continue, but never attach a late result to edited or replaced history.
async function background(chat: ChatSession, index: number, generate: (signal: AbortSignal) => Promise<string>) {
    const controller = new AbortController();
    chat.backgroundSummary = controller;
    const view = chat.view;
    const history = () =>
        JSON.stringify(
            chat.messages
                .slice(0, index + 1)
                .map((row) => [row.name, row.mes, row.is_system, fields(row.extra).memory]),
        );
    const before = history();
    try {
        const value = await generate(controller.signal);
        while (chat.pending) await chat.pending;
        if (
            !value ||
            controller.signal.aborted ||
            chat.view !== view ||
            chat.saveError ||
            index >= chat.messages.length - 1 ||
            history() !== before ||
            chat.currentSummary().index > index
        )
            return;
        await chat.saveSummary(value, index);
    } catch (error) {
        if (!controller.signal.aborted)
            toast.error(error instanceof Error ? error.message : 'Could not update the summary.');
    } finally {
        chat.backgroundSummary = undefined;
    }
}

export function summaryCommand(
    host: CommandHost,
    chat: ChatSession,
    connection: Connection,
    quietPrompt: (options: CommandGeneration) => Promise<string>,
) {
    const { solo, messages, signal } = host;
    async function summarize(automatic = false, text = '', args?: NamedArguments) {
        const memory = solo.memory;
        if (!memory) throw new Error('Enable Summarize to use /summarize.');
        if (text && args?.source && args.source !== 'main') {
            toast.warning('Invalid summarization source specified.');
            return '';
        }
        if (!connection.active || connection.dirty || connection.modelProblem)
            throw new Error('Check your connection in AI before generating a summary.');
        const prompt = substituteParams((text && string(args?.prompt)) || memory.prompt, {
            dynamicMacros: { words: String(memory.promptWords) },
        });
        if (!text && (!prompt || !messages.length)) {
            if (automatic) return '';
            throw new Error('Add a message and a summary prompt first.');
        }

        const length = memory.overrideResponseLength;
        const context = { ...solo, regex: host.regex() };
        async function raw(input: string, signal: AbortSignal) {
            const result = await rawGeneration(context, signal, {
                prompt: input,
                system: prompt,
                length,
                prefill: '',
                trim: true,
                stop: [],
            });
            return splitReasoning(context.power, result)?.content ?? result;
        }

        // An explicit excerpt only returns a pipe value, even in a chat with a saved summary.
        if (text) return raw(text, signal);
        let value: string;
        let index: number;
        if (memory.prompt_builder === 0) {
            value = await quietPrompt({ quietPrompt: prompt, skipWIAN: memory.SkipWIAN, length });
            index = Math.max(0, messages.length - 2);
        } else {
            const { budget, counter } = summaryBudget(context, memory);
            const excerpt = rawSummary(messages, memory, prompt, budget, counter.getTokenCount);
            if (!excerpt) {
                if (automatic) return '';
                throw new Error(
                    'No new messages fit. Try restoring the previous summary or increasing the context size.',
                );
            }
            index = excerpt.index;
            if (automatic && memory.prompt_builder === 2) {
                void background(chat, index, (signal) => raw(excerpt.text, signal));
                return '';
            }
            value = await raw(excerpt.text, signal);
        }
        signal.throwIfAborted();
        if (!chat.view || !messages[index]) return '';
        if (!value) throw new Error('The provider returned an empty summary.');
        setSummary(messages, index, value);
        host.changed();
        return value;
    }

    const command: SlashCommand = {
        name: 'summarize',
        namedArgumentList: [{ name: 'source' }, { name: 'prompt' }, { name: 'quiet' }],
        async callback(args, value) {
            const text = String(value ?? '').trim();
            const notice = !text && !isTrueBoolean(String(args.quiet)) ? toast.loading('Summarizing chat…') : undefined;
            try {
                return await summarize(false, text, args);
            } catch (error) {
                if (!signal.aborted)
                    toast.error(error instanceof Error ? error.message : 'Could not generate a summary.');
                return '';
            } finally {
                if (notice !== undefined) toast.dismiss(notice);
                if (!signal.aborted) host.resume();
            }
        },
    };
    return { command, summarize };
}
