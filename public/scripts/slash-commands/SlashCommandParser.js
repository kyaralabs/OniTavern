import { hljs } from '../../lib.js';
import { power_user } from '../power-user.js';
import { SlashCommandParser as Parser, PARSER_FLAG } from '#shared/slash-commands/SlashCommandParser.js';
import { registerCommand } from '#shared/slash-commands/SlashCommand.js';
import { SlashCommand } from './SlashCommand.js';
import { ARGUMENT_TYPE, SlashCommandArgument } from './SlashCommandArgument.js';
import { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.js';
import { AutoCompleteNameResult } from '../autocomplete/AutoCompleteNameResult.js';
import { SlashCommandQuickReplyAutoCompleteOption } from './SlashCommandQuickReplyAutoCompleteOption.js';
import { SlashCommandVariableAutoCompleteOption } from './SlashCommandVariableAutoCompleteOption.js';
import { SlashCommandAutoCompleteNameResult } from './SlashCommandAutoCompleteNameResult.js';
import { SlashCommandEnumValue } from './SlashCommandEnumValue.js';
import { findUnclosedScopes, buildMacroAutoCompleteResult } from '../autocomplete/MacroAutoCompleteHelper.js';
import { commonEnumProviders } from './SlashCommandCommonEnumsProvider.js';
import { parseMacroContext } from '../autocomplete/EnhancedMacroAutoCompleteOption.js';

/** @typedef {import('./SlashCommand.js').NamedArgumentsCapture} NamedArgumentsCapture */
/** @typedef {import('./SlashCommand.js').NamedArguments} NamedArguments */
/** @typedef {import('../autocomplete/EnhancedMacroAutoCompleteOption.js').MacroAutoCompleteContext} MacroAutoCompleteContext */
/** @typedef {import('../autocomplete/EnhancedMacroAutoCompleteOption.js').EnhancedMacroAutoCompleteOptions} EnhancedMacroAutoCompleteOptions */

export { PARSER_FLAG };
/** @typedef {import('#shared/slash-commands/SlashCommandParser.js').ParserFlags} ParserFlags */

export class SlashCommandParser extends Parser {
    /** @type {Object.<string, SlashCommand>} */ static commands = {};

    /**
     * @deprecated Use SlashCommandParser.addCommandObject() instead.
     * @param {string} command Command name
     * @param {(namedArguments:NamedArguments|NamedArgumentsCapture, unnamedArguments:string|SlashCommandClosure|(string|SlashCommandClosure)[])=>string|SlashCommandClosure|Promise<string|SlashCommandClosure>} callback callback The function to execute when the command is called
     * @param {string[]} aliases List of alternative command names
     * @param {string} helpString Help text shown in autocomplete and command browser
     */
    static addCommand(command, callback, aliases, helpString = '') {
        this.addCommandObject(
            SlashCommand.fromProps({
                name: command,
                callback,
                aliases,
                helpString,
            }),
        );
    }
    /**
     *
     * @param {SlashCommand} command
     */
    static addCommandObject(command) {
        const reserved = ['/', '#', ':', 'parser-flag', 'breakpoint'];
        for (const start of reserved) {
            if (
                command.name.toLowerCase().startsWith(start) ||
                (command.aliases ?? []).find((a) => a.toLowerCase().startsWith(start))
            ) {
                throw new Error(`Illegal Name. Slash command name cannot begin with "${start}".`);
            }
        }
        this.addCommandObjectUnsafe(command);
    }
    /**
     *
     * @param {SlashCommand} command
     */
    static addCommandObjectUnsafe(command) {
        const stack = new Error().stack.split('\n').map((it) => it.trim());
        command.isExtension = stack.find((it) => it.includes('/scripts/extensions/')) != null;
        if (command.isExtension) {
            command.source = stack
                .find((it) => it.includes('/scripts/extensions/'))
                .replace(/^.*?\/scripts\/extensions\/([^/]+)\/.*$/, '$1');
        } else {
            const idx = stack.findLastIndex((it) => it.includes('at SlashCommandParser.')) + 1;
            command.source = stack[idx].replace(/^.*?\/((?:scripts\/)?(?:[^/]+)\.js).*$/, '$1');
        }

        registerCommand(this.commands, command);
    }

    /** @type {{start:number, end:number, name:string}[]} */ macroIndex = [];

    constructor() {
        super(SlashCommandParser.commands);
        this.indexMacros = (offset, text) => this.indexMacroNames(offset, text);
        // add dummy commands for help strings / autocomplete
        if (!Object.keys(this.commands).includes('parser-flag')) {
            const help = {};
            help[PARSER_FLAG.STRICT_ESCAPING] =
                'Allows to escape all delimiters with backslash, and allows escaping of backslashes.';
            SlashCommandParser.addCommandObjectUnsafe(
                SlashCommand.fromProps({
                    name: 'parser-flag',
                    unnamedArgumentList: [
                        SlashCommandArgument.fromProps({
                            description: 'The parser flag to modify.',
                            typeList: [ARGUMENT_TYPE.STRING],
                            isRequired: true,
                            enumList: Object.keys(PARSER_FLAG).map(
                                (flag) => new SlashCommandEnumValue(flag, help[PARSER_FLAG[flag]]),
                            ),
                        }),
                        SlashCommandArgument.fromProps({
                            description: 'The state of the parser flag to set.',
                            typeList: [ARGUMENT_TYPE.BOOLEAN],
                            defaultValue: 'on',
                            enumList: commonEnumProviders.boolean('onOff')(),
                        }),
                    ],
                    splitUnnamedArgument: true,
                    helpString: 'Set a parser flag.',
                }),
            );
        }
        if (!Object.keys(this.commands).includes('/')) {
            SlashCommandParser.addCommandObjectUnsafe(
                SlashCommand.fromProps({
                    name: '/',
                    aliases: ['#'],
                    unnamedArgumentList: [
                        SlashCommandArgument.fromProps({
                            description: 'commentary',
                            typeList: [ARGUMENT_TYPE.STRING],
                        }),
                    ],
                    helpString: 'Write a comment.',
                }),
            );
        }
        if (!Object.keys(this.commands).includes('breakpoint')) {
            SlashCommandParser.addCommandObjectUnsafe(
                SlashCommand.fromProps({
                    name: 'breakpoint',
                    helpString: 'Set a breakpoint for debugging in the QR Editor.',
                }),
            );
        }
        if (!Object.keys(this.commands).includes('break')) {
            SlashCommandParser.addCommandObjectUnsafe(
                SlashCommand.fromProps({
                    name: 'break',
                    helpString: 'Break out of a loop or closure executed through /run or /:',
                    unnamedArgumentList: [
                        SlashCommandArgument.fromProps({
                            description: 'value to pass down the pipe instead of the current pipe value',
                            typeList: Object.values(ARGUMENT_TYPE),
                        }),
                    ],
                }),
            );
        }

        //TODO should not be re-registered from every instance
        this.registerLanguage();
    }
    registerLanguage() {
        // NUMBER mode is copied from highlightjs's own implementation for JavaScript
        // https://tc39.es/ecma262/#sec-literals-numeric-literals
        const decimalDigits = '[0-9](_?[0-9])*';
        const frac = `\\.(${decimalDigits})`;
        // DecimalIntegerLiteral, including Annex B NonOctalDecimalIntegerLiteral
        // https://tc39.es/ecma262/#sec-additional-syntax-numeric-literals
        const decimalInteger = '0|[1-9](_?[0-9])*|0[0-7]*[89][0-9]*';
        const NUMBER = {
            className: 'number',
            variants: [
                // DecimalLiteral
                { begin: `(\\b(${decimalInteger})((${frac})|\\.)?|(${frac}))` + `[eE][+-]?(${decimalDigits})\\b` },
                { begin: `\\b(${decimalInteger})\\b((${frac})\\b|\\.)?|(${frac})\\b` },

                // DecimalBigIntegerLiteral
                { begin: '\\b(0|[1-9](_?[0-9])*)n\\b' },

                // NonDecimalIntegerLiteral
                { begin: '\\b0[xX][0-9a-fA-F](_?[0-9a-fA-F])*n?\\b' },
                { begin: '\\b0[bB][0-1](_?[0-1])*n?\\b' },
                { begin: '\\b0[oO][0-7](_?[0-7])*n?\\b' },

                // LegacyOctalIntegerLiteral (does not include underscore separators)
                // https://tc39.es/ecma262/#sec-additional-syntax-numeric-literals
                { begin: '\\b0[0-7]+n?\\b' },
            ],
            relevance: 0,
        };

        function getQuotedRunRegex() {
            try {
                return new RegExp('(".+?(?<!\\\\)")|((?:[^\\s\\|"]|"[^"]*")*)(\\||$|\\s)');
            } catch {
                // fallback for browsers that don't support lookbehind
                return /(".+?")|(\S+?)(\||$|\s)/;
            }
        }

        const BLOCK_COMMENT = {
            scope: 'comment',
            begin: /\/\*/,
            end: /\*\|/,
            contains: [],
        };
        const COMMENT = {
            scope: 'comment',
            begin: /\/[/#]/,
            end: /\||$|:}/,
            contains: [],
        };
        const ABORT = {
            begin: /\/(abort|breakpoint)/,
            beginScope: 'abort',
            end: /\||$|(?=:})/,
            excludeEnd: false,
            returnEnd: true,
            contains: [],
        };
        const IMPORT = {
            scope: 'command',
            begin: /\/(import)/,
            beginScope: 'keyword',
            end: /\||$|(?=:})/,
            excludeEnd: false,
            returnEnd: true,
            contains: [],
        };
        const BREAK = {
            scope: 'command',
            begin: /\/(break)/,
            beginScope: 'keyword',
            end: /\||$|(?=:})/,
            excludeEnd: false,
            returnEnd: true,
            contains: [],
        };
        const LET = {
            begin: [/\/(let|var)\s+/],
            beginScope: {
                1: 'variable',
            },
            end: /\||$|:}/,
            excludeEnd: false,
            returnEnd: true,
            contains: [],
        };
        const SETVAR = {
            begin: /\/(setvar|setglobalvar)\s+/,
            beginScope: 'variable',
            end: /\||$|:}/,
            excludeEnd: false,
            returnEnd: true,
            contains: [],
        };
        const GETVAR = {
            begin: /\/(getvar|getglobalvar)\s+/,
            beginScope: 'variable',
            end: /\||$|:}/,
            excludeEnd: false,
            returnEnd: true,
            contains: [],
        };
        const RUN = {
            match: [/\/:/, getQuotedRunRegex(), /\||$|(?=:})/],
            className: {
                1: 'variable.language',
                2: 'title.function.invoke',
            },
            contains: [], // defined later
        };
        const COMMAND = {
            scope: 'command',
            begin: /\/\S+/,
            beginScope: 'title.function',
            end: /\||$|(?=:})/,
            excludeEnd: false,
            returnEnd: true,
            contains: [], // defined later
        };
        const CLOSURE = {
            scope: 'closure',
            begin: /{:/,
            end: /:}(\(\))?/,
            beginScope: 'punctuation',
            endScope: 'punctuation',
            contains: [], // defined later
        };
        const NAMED_ARG = {
            scope: 'property',
            begin: /\w+=/,
            end: '',
        };
        const MACRO = {
            scope: 'variable',
            begin: /{{/,
            end: /}}/,
        };
        const PIPEBREAK = {
            beginScope: 'pipebreak',
            begin: /\|\|/,
            end: '',
        };
        const PIPE = {
            beginScope: 'pipe',
            begin: /\|/,
            end: '',
        };
        BLOCK_COMMENT.contains.push(BLOCK_COMMENT);
        RUN.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, hljs.QUOTE_STRING_MODE, NUMBER, MACRO, CLOSURE);
        IMPORT.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, NUMBER, MACRO, CLOSURE, hljs.QUOTE_STRING_MODE);
        BREAK.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, NUMBER, MACRO, CLOSURE, hljs.QUOTE_STRING_MODE);
        LET.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, NUMBER, MACRO, CLOSURE, hljs.QUOTE_STRING_MODE);
        SETVAR.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, NUMBER, MACRO, CLOSURE, hljs.QUOTE_STRING_MODE);
        GETVAR.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, hljs.QUOTE_STRING_MODE, NUMBER, MACRO, CLOSURE);
        ABORT.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, NUMBER, MACRO, CLOSURE, hljs.QUOTE_STRING_MODE);
        COMMAND.contains.push(hljs.BACKSLASH_ESCAPE, NAMED_ARG, NUMBER, MACRO, CLOSURE, hljs.QUOTE_STRING_MODE);
        CLOSURE.contains.push(
            hljs.BACKSLASH_ESCAPE,
            BLOCK_COMMENT,
            COMMENT,
            ABORT,
            IMPORT,
            BREAK,
            NAMED_ARG,
            NUMBER,
            MACRO,
            RUN,
            LET,
            GETVAR,
            SETVAR,
            COMMAND,
            'self',
            hljs.QUOTE_STRING_MODE,
            PIPEBREAK,
            PIPE,
        );
        hljs.registerLanguage('stscript', () => ({
            case_insensitive: false,
            keywords: [],
            contains: [
                hljs.BACKSLASH_ESCAPE,
                BLOCK_COMMENT,
                COMMENT,
                ABORT,
                IMPORT,
                BREAK,
                RUN,
                LET,
                GETVAR,
                SETVAR,
                COMMAND,
                CLOSURE,
                PIPEBREAK,
                PIPE,
            ],
        }));
    }

    getHelpString() {
        return '<div class="slashHelp">Loading...</div>';
    }

    /**
     *
     * @param {*} text The text to parse.
     * @param {*} index Index to check for names (cursor position).
     */
    async getNameAt(text, index) {
        if (this.text != text) {
            try {
                this.parse(text, false);
            } catch (e) {
                // do nothing
                console.warn(e);
            }
        }
        const executor =
            this.commandIndex.filter((it) => it.start <= index && (it.end >= index || it.end == null)).slice(-1)[0] ??
            null;

        if (executor) {
            const childClosure =
                this.closureIndex.find(
                    (it) => it.start <= index && (it.end >= index || it.end == null) && it.start > executor.start,
                ) ?? null;
            if (childClosure !== null) return null;
            // Check if cursor is inside a macro
            const macroEntry = this.macroIndex.findLast((it) => it.start <= index && it.end >= index);
            if (macroEntry) {
                // Build macro info object for shared function
                const macroContent = text.slice(
                    macroEntry.start + 2,
                    macroEntry.end - (text.slice(macroEntry.end - 2, macroEntry.end) === '}}' ? 2 : 0),
                );
                const macro = {
                    start: macroEntry.start,
                    end: macroEntry.end,
                    content: macroContent,
                };

                // Use the shared macro autocomplete builder
                const result = await buildMacroAutoCompleteResult(text, index, { macro });
                if (result) return result;
            }

            // Check if cursor is in scoped content of an unclosed macro (not inside a macro)
            const textUpToCursor = text.slice(0, index);
            const unclosedScopes = findUnclosedScopes(textUpToCursor);
            if (unclosedScopes.length > 0) {
                // Use the shared macro autocomplete builder for scoped content
                const result = await buildMacroAutoCompleteResult(text, index, {
                    macro: null,
                    textUpToCursor,
                    unclosedScopes,
                });
                if (result) return result;
            }
            if (executor.name == ':') {
                const options =
                    this.scopeIndex[this.commandIndex.indexOf(executor)]?.allVariableNames?.map(
                        (it) => new SlashCommandVariableAutoCompleteOption(it),
                    ) ?? [];
                try {
                    if ('quickReplyApi' in globalThis) {
                        const qrApi = globalThis.quickReplyApi;
                        options.push(
                            ...qrApi
                                .listSets()
                                .map((set) => qrApi.listQuickReplies(set).map((qr) => `${set}.${qr}`))
                                .flat()
                                .map((qr) => new SlashCommandQuickReplyAutoCompleteOption(qr)),
                        );
                    }
                } catch {
                    /* empty */
                }
                const result = new AutoCompleteNameResult(
                    executor.unnamedArgumentList[0]?.value.toString(),
                    executor.start,
                    options,
                    true,
                    () => `No matching variables in scope and no matching Quick Replies for "${result.name}"`,
                    () => 'No variables in scope and no Quick Replies found.',
                );
                return result;
            }
            const result = new SlashCommandAutoCompleteNameResult(
                executor,
                this.scopeIndex[this.commandIndex.indexOf(executor)],
                SlashCommandParser.commands,
            );
            return result;
        }
        return null;
    }

    parse(text, verifyCommandNames = true, flags = null, abortController = null, debugController = null) {
        this.macroIndex = [];
        const strict = PARSER_FLAG.STRICT_ESCAPING;
        return super.parse(
            text,
            verifyCommandNames,
            {
                [strict]: flags?.[strict] ?? power_user.stscript.parser.flags[strict],
            },
            abortController,
            debugController,
        );
    }

    indexMacroNames(offset, text) {
        // Index all macros including nested ones
        // We need to track brace depth to properly handle nested macros like {{reverse::Hey {{user}}}}
        let i = 0;
        while (i < text.length - 1) {
            // Look for macro start {{
            if (text[i] === '{' && text[i + 1] === '{') {
                const macroStart = i;
                i += 2; // Skip {{

                // Find where this macro ends, tracking nested braces
                let depth = 1;
                let macroEnd = text.length; // Default to end if unclosed

                while (i < text.length - 1 && depth > 0) {
                    if (text[i] === '{' && text[i + 1] === '{') {
                        // Nested macro start - recursively index it
                        // The nested macro will be indexed in subsequent iterations
                        depth++;
                        i += 2;
                    } else if (text[i] === '}' && text[i + 1] === '}') {
                        depth--;
                        if (depth === 0) {
                            macroEnd = i + 2; // Include the closing }}
                        }
                        i += 2;
                    } else {
                        i++;
                    }
                }

                // Extract macro content (between {{ and }} or end)
                const contentEnd = macroEnd === text.length ? macroEnd : macroEnd - 2;
                const macroContent = text.slice(macroStart + 2, contentEnd);

                // Use parseMacroContext to extract the identifier
                const context = parseMacroContext(macroContent, macroContent.length);

                this.macroIndex.push({
                    start: offset + macroStart,
                    end: offset + macroEnd,
                    name: context.identifier,
                });

                // Continue from where we left off (don't skip ahead)
                // This ensures nested macros get their own index entries
                i = macroStart + 2; // Move past the opening {{ to look for nested macros
                // Skip to find nested {{ inside this macro's content
                while (i < contentEnd) {
                    if (text[i] === '{' && i + 1 < text.length && text[i + 1] === '{') {
                        break; // Found nested macro, outer loop will handle it
                    }
                    i++;
                }
                if (i >= contentEnd) {
                    // No nested macro found, skip to end of this macro
                    i = macroEnd;
                }
            } else {
                i++;
            }
        }
    }
}
