import Fuse from 'fuse.js';
import { registerCommand, type NamedArguments, type UnnamedArguments } from '#shared/slash-commands/SlashCommand.js';
import { SlashCommandAbortController } from '#shared/slash-commands/SlashCommandAbortController.js';
import { SlashCommandParser, PARSER_FLAG } from '#shared/slash-commands/SlashCommandParser.js';
import { returnCommandValue, type CommandOutput } from '#shared/slash-commands/returns.js';
import { createPipeCommands } from '#shared/slash-commands/pipes.js';
import { createVariableCommands, variableList } from '#shared/slash-commands/variables.js';
import type { ProviderModel } from '#shared/chat-completion-models.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { ChatRows, Target } from './chat.ts';
import { groupContext } from './group-turn.ts';
import { beginMacros } from './chat-macros.ts';
import { fields, loadMacroContext, type Fields, type MacroContext } from './solo.ts';

export type { CommandOutput };

export async function loadCommandChat(
    target: Target,
    settings: Settings,
    metadata: Fields,
    models: ProviderModel[] | null,
    signal: AbortSignal,
) {
    // Commands can run without a provider. No group member is speaking yet.
    const group = target.group ? await groupContext(target.group, signal) : undefined;
    return loadMacroContext(target.avatar ?? '', settings, metadata, signal, group, models);
}

export function prepareCommands(
    solo: MacroContext,
    messages: ChatRows,
    file: string,
    output: CommandOutput,
    displayed: () => string | undefined,
    input?: () => string,
    controller?: SlashCommandAbortController,
    previous?: Pick<ReturnType<typeof beginMacros>, 'globals' | 'writes'>,
) {
    let binding = beginMacros(solo, messages, file, 'script', {}, input, displayed, previous);
    return {
        ...commandParser(solo, file, output, binding, controller),
        ...binding,
        refresh() {
            binding = beginMacros(solo, messages, file, 'script', {}, input, displayed, binding);
        },
        resume: () => binding.resume(),
    };
}

export function commandParser(
    solo: MacroContext,
    file: string,
    output: CommandOutput,
    {
        variables,
        globals,
        writes,
        checkMacros,
    }: Pick<ReturnType<typeof beginMacros>, 'variables' | 'globals' | 'writes' | 'checkMacros'>,
    controller = new SlashCommandAbortController(),
) {
    const parser = new SlashCommandParser();
    const strict = PARSER_FLAG.STRICT_ESCAPING;
    const flags = fields(fields(fields(solo.power.stscript).parser).flags);

    function parse(text: string, args?: Pick<NamedArguments, '_parserFlags'>) {
        return parser.parse(text, true, args?._parserFlags ?? { [strict]: !!flags[strict] }, controller);
    }

    async function execute(text: string, args?: NamedArguments) {
        const closure = parse(text, args);
        closure.scope.parent = args?._scope ?? null;
        const result = await closure.execute();
        checkMacros();
        return result;
    }

    function list(args: NamedArguments) {
        const { entries, text } = variableList(args.scope, file, fields(solo.metadata.variables), globals);
        return returnCommandValue(String(args.return ?? 'popup-html'), entries, text, output);
    }

    function wait(ms: number) {
        return new Promise<void>((resolve) => {
            const timer = setTimeout(finish, ms);
            function finish() {
                clearTimeout(timer);
                controller.removeEventListener('abort', finish);
                resolve();
            }
            controller.addEventListener('abort', finish);
        });
    }

    const { commands, resolveVariable } = createVariableCommands({ variables, parse, execute, list, wait });
    const replies: { run?: (name: string, args: NamedArguments) => Promise<UnnamedArguments> } = {};
    const pipes = createPipeCommands({
        runQuickReply(name, args) {
            if (!replies.run) throw new Error('Quick Reply extension is not loaded');
            return replies.run(name, args);
        },
        Fuse,
        wait,
        resolveVariable,
        metadata: () => solo.metadata,
        saveMetadata: () => {
            if (writes) writes.local = true;
        },
    });
    for (const command of [...commands, ...pipes]) registerCommand(parser.commands, command);
    return { execute, parse, controller, parser, resolveVariable, replies };
}
