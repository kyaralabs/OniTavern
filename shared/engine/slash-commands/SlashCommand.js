/**
 * The execution engine needs only the argument rules and callback.
 * Help, highlighting and suggestions stay with the page that renders them.
 *
 * @typedef {import('./SlashCommandClosure.js').SlashCommandClosure} SlashCommandClosure
 * @typedef {string | SlashCommandClosure | (string | SlashCommandClosure)[]} UnnamedArguments
 * @typedef {Record<string, UnnamedArguments | undefined>} NamedArgumentsCapture
 * @typedef {NamedArgumentsCapture & {
 *   _scope: import('./SlashCommandScope.js').SlashCommandScope,
 *   _parserFlags?: import('./SlashCommandParser.js').ParserFlags,
 *   _abortController?: import('./SlashCommandAbortController.js').SlashCommandAbortController | null,
 *   _debugController?: import('./SlashCommandDebugController.js').SlashCommandDebugController | null,
 *   _hasUnnamedArgument: boolean,
 * }} NamedArguments
 * @typedef {object} SlashCommand
 * @property {string} name
 * @property {string[]} [aliases]
 * @property {{name: string, acceptsMultiple?: boolean}[]} namedArgumentList
 * @property {unknown[]} [unnamedArgumentList]
 * @property {boolean} [splitUnnamedArgument]
 * @property {number} [splitUnnamedArgumentCount]
 * @property {boolean} [rawQuotes]
 * @property {(args: NamedArguments, value: UnnamedArguments) => UnnamedArguments | Promise<UnnamedArguments>} callback
 */

/**
 * @param {Record<string, SlashCommand>} commands
 * @param {SlashCommand} command
 */
export function registerCommand(commands, command) {
    const names = [command.name, ...(command.aliases ?? [])];
    if (names.some((name) => Object.hasOwn(commands, name))) {
        console.trace('WARN: Duplicate slash command registered!', names);
    }
    for (const name of names) commands[name] = command;
}
