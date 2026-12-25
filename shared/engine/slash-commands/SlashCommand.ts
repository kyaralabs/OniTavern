import type { SlashCommandAbortController } from './SlashCommandAbortController.ts';
import type { SlashCommandClosure } from './SlashCommandClosure.ts';
import type { SlashCommandDebugController } from './SlashCommandDebugController.ts';
import type { ParserFlags } from './SlashCommandParser.ts';
import type { SlashCommandScope } from './SlashCommandScope.ts';

/**
 * The execution engine needs only the argument rules and callback.
 * Help, highlighting and suggestions stay with the page that renders them.
 */
export type UnnamedArguments = string | SlashCommandClosure | (string | SlashCommandClosure)[];
export type NamedArgumentsCapture = Record<string, UnnamedArguments | undefined>;
export type NamedArguments = NamedArgumentsCapture & {
    _scope: SlashCommandScope;
    _parserFlags?: ParserFlags;
    _abortController?: SlashCommandAbortController | null;
    _debugController?: SlashCommandDebugController | null;
    _hasUnnamedArgument: boolean;
};
export type SlashCommand = {
    name: string;
    aliases?: string[];
    namedArgumentList: { name: string; acceptsMultiple?: boolean }[];
    splitUnnamedArgument?: boolean;
    splitUnnamedArgumentCount?: number;
    rawQuotes?: boolean;
    callback: (args: NamedArguments, value: UnnamedArguments) => UnnamedArguments | Promise<UnnamedArguments>;
};

export function registerCommand(commands: Record<string, SlashCommand>, command: SlashCommand) {
    const names = [command.name, ...(command.aliases ?? [])];
    if (names.some((name) => Object.hasOwn(commands, name))) {
        console.trace('WARN: Duplicate slash command registered!', names);
    }
    for (const name of names) commands[name] = command;
}
