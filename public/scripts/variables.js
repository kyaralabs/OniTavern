import { createVariableCommands, variableList } from '#shared/slash-commands/variables.js';
import { createVariables } from '#shared/macros/variables.js';
import { chat_metadata, getCurrentChatId, saveSettingsDebounced } from '../script.js';
import { extension_settings, saveMetadataDebounced } from './extensions.js';
import { executeSlashCommandsWithOptions } from './slash-commands.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { SlashCommandAbortController } from '#shared/slash-commands/SlashCommandAbortController.js';
import {
    ARGUMENT_TYPE,
    SlashCommandArgument,
    SlashCommandNamedArgument,
} from './slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from './slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue, enumTypes } from './slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { slashCommandReturnHelper } from './slash-commands/SlashCommandReturnHelper.js';
import { convertValueType } from '#shared/slash-commands/convertValueType.js';

export const variables = createVariables({
    getChatMetadata: () => chat_metadata,
    getGlobalVariables: () => extension_settings.variables.global,
    saveMetadataDebounced: () => saveMetadataDebounced(),
    saveSettingsDebounced: () => saveSettingsDebounced(),
    convertValueType,
});

const { commands: definitions, resolveVariable } = createVariableCommands({
    variables,
    parse: (text, args) => new SlashCommandParser().parse(text, true, args._parserFlags, args._abortController),
    execute: (text, args) =>
        executeSlashCommandsWithOptions(text, {
            handleExecutionErrors: false,
            handleParserErrors: false,
            parserFlags: args._parserFlags,
            scope: args._scope,
            abortController: args._abortController ?? new SlashCommandAbortController(),
        }),
    list: listVariablesCallback,
});

export { resolveVariable };

function listVariablesCallback(args) {
    const { entries, text } = variableList(
        args.scope,
        getCurrentChatId(),
        (chat_metadata.variables ??= {}),
        extension_settings.variables.global,
    );
    return slashCommandReturnHelper.doReturn(args.return ?? 'popup-html', entries, { objectToStringFunc: () => text });
}

export function registerVariableCommands() {
    const commands = Object.fromEntries(definitions.map((command) => [command.name, command]));

    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.listvar,
            helpString:
                'List registered chat variables. Displays variables in a popup by default. Use the <code>return</code> argument to change the return type.',
            returns: 'JSON list of local variables',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'scope',
                    description: 'filter variables by scope',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: 'all',
                    isRequired: false,
                    forceEnum: true,
                    enumList: [
                        new SlashCommandEnumValue('all', 'All variables', enumTypes.enum, enumIcons.variable),
                        new SlashCommandEnumValue('local', 'Local variables', enumTypes.enum, enumIcons.localVariable),
                        new SlashCommandEnumValue(
                            'global',
                            'Global variables',
                            enumTypes.enum,
                            enumIcons.globalVariable,
                        ),
                    ],
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'return',
                    description: 'The way how you want the return value to be provided',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: 'popup-html',
                    enumList: slashCommandReturnHelper.enumList({
                        allowPipe: false,
                        allowObject: true,
                        allowChat: true,
                        allowPopup: true,
                        allowTextVersion: false,
                    }),
                    forceEnum: true,
                }),
            ],
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.setvar,
            returns: 'the set variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('local'),
                    forceEnum: false,
                }),
                new SlashCommandNamedArgument(
                    'index',
                    'list index',
                    [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.STRING],
                    false,
                ),
                SlashCommandNamedArgument.fromProps({
                    name: 'as',
                    description: 'change the type of the value when used with index',
                    forceEnum: true,
                    enumProvider: commonEnumProviders.types,
                    isRequired: false,
                    defaultValue: 'string',
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(
                    'value',
                    [
                        ARGUMENT_TYPE.STRING,
                        ARGUMENT_TYPE.NUMBER,
                        ARGUMENT_TYPE.BOOLEAN,
                        ARGUMENT_TYPE.LIST,
                        ARGUMENT_TYPE.DICTIONARY,
                    ],
                    true,
                ),
            ],
            helpString: `
            <div>
                Set a local variable value and pass it down the pipe. The <code>index</code> argument is optional.
                To convert the value to a specific JSON type when using <code>index</code>, use the <code>as</code> argument.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/setvar key=color green</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/setvar key=ages index=John as=number 21</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.getvar,
            returns: 'the variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    enumProvider: commonEnumProviders.variables('local'),
                }),
                new SlashCommandNamedArgument(
                    'index',
                    'list index',
                    [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.STRING],
                    false,
                ),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'key',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: false,
                    enumProvider: commonEnumProviders.variables('local'),
                }),
            ],
            helpString: `
            <div>
                Get a local variable value and pass it down the pipe. The <code>index</code> argument is optional.
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/getvar height</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/getvar key=height</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/getvar index=3 costumes</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.addvar,
            returns: 'the new variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('local'),
                    forceEnum: false,
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(
                    'value to add to the variable',
                    [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.STRING],
                    true,
                ),
            ],
            helpString: `
            <div>
                Add a value to a local variable and pass the result down the pipe.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/addvar key=score 10</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.setglobalvar,
            returns: 'the set global variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('global'),
                    forceEnum: false,
                }),
                new SlashCommandNamedArgument(
                    'index',
                    'list index',
                    [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.STRING],
                    false,
                ),
                SlashCommandNamedArgument.fromProps({
                    name: 'as',
                    description: 'change the type of the value when used with index',
                    forceEnum: true,
                    enumProvider: commonEnumProviders.types,
                    isRequired: false,
                    defaultValue: 'string',
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(
                    'value',
                    [
                        ARGUMENT_TYPE.STRING,
                        ARGUMENT_TYPE.NUMBER,
                        ARGUMENT_TYPE.BOOLEAN,
                        ARGUMENT_TYPE.LIST,
                        ARGUMENT_TYPE.DICTIONARY,
                    ],
                    true,
                ),
            ],
            helpString: `
            <div>
                Set a global variable value and pass it down the pipe. The <code>index</code> argument is optional.
                To convert the value to a specific JSON type when using <code>index</code>, use the <code>as</code> argument.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/setglobalvar key=color green</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/setglobalvar key=ages index=John as=number 21</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.getglobalvar,
            returns: 'global variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    enumProvider: commonEnumProviders.variables('global'),
                }),
                new SlashCommandNamedArgument(
                    'index',
                    'list index',
                    [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.STRING],
                    false,
                ),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'key',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    enumProvider: commonEnumProviders.variables('global'),
                }),
            ],
            helpString: `
            <div>
                Get a global variable value and pass it down the pipe. The <code>index</code> argument is optional.
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/getglobalvar height</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/getglobalvar key=height</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/getglobalvar index=3 costumes</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.addglobalvar,
            returns: 'the new variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('global'),
                    forceEnum: false,
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(
                    'value to add to the variable',
                    [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.STRING],
                    true,
                ),
            ],
            helpString: `
            <div>
                Add a value to a global variable and pass the result down the pipe.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/addglobalvar key=score 10</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.incvar,
            returns: 'the new variable value',
            unnamedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('local'),
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Increment a local variable by 1 and pass the result down the pipe.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/incvar score</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.decvar,
            returns: 'the new variable value',
            unnamedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('local'),
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Decrement a local variable by 1 and pass the result down the pipe.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/decvar score</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.incglobalvar,
            returns: 'the new variable value',
            unnamedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('global'),
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Increment a global variable by 1 and pass the result down the pipe.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/incglobalvar score</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.decglobalvar,
            returns: 'the new variable value',
            unnamedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('global'),
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Decrement a global variable by 1 and pass the result down the pipe.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/decglobalvar score</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.if,
            returns: 'result of the executed command ("then" or "else")',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'left',
                    description: 'left operand',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.STRING, ARGUMENT_TYPE.NUMBER],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('all'),
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'right',
                    description: 'right operand',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.STRING, ARGUMENT_TYPE.NUMBER],
                    enumProvider: commonEnumProviders.variables('all'),
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'rule',
                    description: 'comparison rule',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: 'eq',
                    enumList: [
                        new SlashCommandEnumValue('eq', 'a == b (strings & numbers)'),
                        new SlashCommandEnumValue('neq', 'a !== b (strings & numbers)'),
                        new SlashCommandEnumValue('in', 'a includes b (strings & numbers as strings)'),
                        new SlashCommandEnumValue('nin', 'a not includes b (strings & numbers as strings)'),
                        new SlashCommandEnumValue('gt', 'a > b (numbers)'),
                        new SlashCommandEnumValue('gte', 'a >= b (numbers)'),
                        new SlashCommandEnumValue('lt', 'a < b (numbers)'),
                        new SlashCommandEnumValue('lte', 'a <= b (numbers)'),
                        new SlashCommandEnumValue('not', '!a (truthy)'),
                    ],
                    forceEnum: true,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'else',
                    description: 'command to execute if not true',
                    typeList: [ARGUMENT_TYPE.CLOSURE, ARGUMENT_TYPE.SUBCOMMAND],
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(
                    'command to execute if true',
                    [ARGUMENT_TYPE.CLOSURE, ARGUMENT_TYPE.SUBCOMMAND],
                    true,
                ),
            ],
            helpString: `
            <div>
                Compares the value of the left operand <code>a</code> with the value of the right operand <code>b</code>,
                and if the condition yields true, then execute any valid slash command enclosed in quotes and pass the
                result of the command execution down the pipe.
            </div>
            <div>
                Numeric values and string literals for left and right operands supported.
            </div>
            <div>
                If the rule is not provided, it defaults to <code>eq</code>.
            </div>
            <div>
                If no right operand is provided, it defaults to checking the <code>left</code> value to be truthy.
                A non-empty string or non-zero number is considered truthy, as is the value <code>true</code> or <code>on</code>.<br />
                Only acceptable rules for no provided right operand are <code>not</code>, and no provided rule - which default to returning whether it is not or is truthy.
            </div>
            <div>
                <strong>Available rules:</strong>
                <ul>
                    <li><code>eq</code> => a == b <small>(strings & numbers)</small></li>
                    <li><code>neq</code> => a !== b <small>(strings & numbers)</small></li>
                    <li><code>in</code> => a includes b <small>(strings & numbers as strings)</small></li>
                    <li><code>nin</code> => a not includes b <small>(strings & numbers as strings)</small></li>
                    <li><code>gt</code> => a > b <small>(numbers)</small></li>
                    <li><code>gte</code> => a >= b <small>(numbers)</small></li>
                    <li><code>lt</code> => a < b <small>(numbers)</small></li>
                    <li><code>lte</code> => a <= b <small>(numbers)</small></li>
                    <li><code>not</code> => !a <small>(truthy)</small></li>
                </ul>
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/if left=score right=10 rule=gte "/speak You win"</code></pre>
                        triggers a /speak command if the value of "score" is greater or equals 10.
                    </li>
                    <li>
                        <pre><code class="language-stscript">/if left={{lastMessage}} rule=in right=surprise {: /echo SURPISE! :}</code></pre>
                        executes a subcommand defined as a closure if the given value contains a specified word.
                    <li>
                        <pre><code class="language-stscript">/if left=myContent {: /echo My content had some content. :}</code></pre>
                        executes the defined subcommand, if the provided value of left is truthy (contains some kind of contant that is not empty or false)
                    </li>
                    <li>
                        <pre><code class="language-stscript">/if left=tree right={{getvar::object}} {: /echo The object is a tree! :}</code></pre>
                        executes the defined subcommand, if the left and right values are equals.
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.while,
            returns: 'result of the last executed command',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'left',
                    description: 'left operand',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.STRING, ARGUMENT_TYPE.NUMBER],
                    isRequired: true,
                    enumProvider: commonEnumProviders.variables('all'),
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'right',
                    description: 'right operand',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.STRING, ARGUMENT_TYPE.NUMBER],
                    enumProvider: commonEnumProviders.variables('all'),
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'rule',
                    description: 'comparison rule',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: 'eq',
                    enumList: [
                        new SlashCommandEnumValue('eq', 'a == b (strings & numbers)'),
                        new SlashCommandEnumValue('neq', 'a !== b (strings & numbers)'),
                        new SlashCommandEnumValue('in', 'a includes b (strings & numbers as strings)'),
                        new SlashCommandEnumValue('nin', 'a not includes b (strings & numbers as strings)'),
                        new SlashCommandEnumValue('gt', 'a > b (numbers)'),
                        new SlashCommandEnumValue('gte', 'a >= b (numbers)'),
                        new SlashCommandEnumValue('lt', 'a < b (numbers)'),
                        new SlashCommandEnumValue('lte', 'a <= b (numbers)'),
                        new SlashCommandEnumValue('not', '!a (truthy)'),
                    ],
                    forceEnum: true,
                }),
                SlashCommandNamedArgument.fromProps({
                    name: 'guard',
                    description: 'disable loop iteration limit',
                    typeList: [ARGUMENT_TYPE.STRING],
                    defaultValue: 'off',
                    enumList: commonEnumProviders.boolean('onOff')(),
                }),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument(
                    'command to execute while true',
                    [ARGUMENT_TYPE.CLOSURE, ARGUMENT_TYPE.SUBCOMMAND],
                    true,
                ),
            ],
            helpString: `
            <div>
                Compares the value of the left operand <code>a</code> with the value of the right operand <code>b</code>,
                and if the condition yields true, then execute any valid slash command enclosed in quotes.
            </div>
            <div>
                Numeric values and string literals for left and right operands supported.
            </div>
            <div>
                <strong>Available rules:</strong>
                <ul>
                    <li><code>eq</code> => a == b <small>(strings & numbers)</small></li>
                    <li><code>neq</code> => a !== b <small>(strings & numbers)</small></li>
                    <li><code>in</code> => a includes b <small>(strings & numbers as strings)</small></li>
                    <li><code>nin</code> => a not includes b <small>(strings & numbers as strings)</small></li>
                    <li><code>gt</code> => a > b <small>(numbers)</small></li>
                    <li><code>gte</code> => a >= b <small>(numbers)</small></li>
                    <li><code>lt</code> => a < b <small>(numbers)</small></li>
                    <li><code>lte</code> => a <= b <small>(numbers)</small></li>
                    <li><code>not</code> => !a <small>(truthy)</small></li>
                </ul>
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/setvar key=i 0 | /while left=i right=10 rule=lt {: /addvar key=i 1 :}</code></pre>
                        adds 1 to the value of "i" until it reaches 10.
                    </li>
                    <li>
                        <pre><code class="language-stscript">/while left=currentword {: /setvar key=currentword {: /do-something-and-return :}() | /echo The current word is "{{getvar::currentword}}" :}</code></pre>
                        executes the defined subcommand as long as the "currentword" variable is truthy (has any content that is not false/empty)
                        </ul>
                        </li>
            </div>
            <div>
                Loops are limited to 100 iterations by default, pass <code>guard=off</code> to disable.
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.times,
            returns: 'result of the last executed command',
            namedArgumentList: [
                new SlashCommandNamedArgument(
                    'guard',
                    'disable loop iteration limit',
                    [ARGUMENT_TYPE.STRING],
                    false,
                    false,
                    null,
                    commonEnumProviders.boolean('onOff')(),
                ),
            ],
            unnamedArgumentList: [
                new SlashCommandArgument('repeats', [ARGUMENT_TYPE.NUMBER], true),
                new SlashCommandArgument('command', [ARGUMENT_TYPE.CLOSURE, ARGUMENT_TYPE.SUBCOMMAND], true),
            ],
            helpString: `
            <div>
                Run a command <code>repeats</code> times. Use a closure to evaluate macros on each iteration.
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/setvar key=i 1 | /times 5 "/addvar key=i 1"</code></pre>
                        adds 1 to the value of "i" 5 times.
                    </li>
                    <li>
                        <pre><code class="language-stscript">/times 4 {: /echo {{timesIndex}} :}</code></pre>
                        echoes the numbers 0 through 3. <code>{{timesIndex}}</code> is replaced with the iteration number (zero-based).
                    </li>
                </ul>
            </div>
            <div>
                Loops are limited to 100 iterations by default, pass <code>guard=off</code> to disable.
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.flushvar,
            unnamedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name or closure that returns a variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.CLOSURE],
                    enumProvider: commonEnumProviders.variables('local'),
                }),
            ],
            helpString: `
            <div>
                Delete a local variable.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/flushvar score</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.flushglobalvar,
            namedArgumentList: [],
            unnamedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name or closure that returns a variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.CLOSURE],
                    enumProvider: commonEnumProviders.variables('global'),
                }),
            ],
            helpString: `
            <div>
                Deletes the specified global variable.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/flushglobalvar score</code></pre>
                        Deletes the global variable <code>score</code>.
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.add,
            returns: 'sum of the provided values',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'values to sum',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.LIST],
                    isRequired: true,
                    acceptsMultiple: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs an addition of the set of values and passes the result down the pipe.
            </div>
            <div>
                Can use variable names, or a JSON array consisting of numbers and variables (with quotes).
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/add 10 i 30 j</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/add ["count", 15, 2, "i"]</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.mul,
            returns: 'product of the provided values',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'values to multiply',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.LIST],
                    isRequired: true,
                    acceptsMultiple: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a multiplication of the set of values and passes the result down the pipe.
            </div>
            <div>
                Can use variable names, or a JSON array consisting of numbers and variables (with quotes).
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/mul 10 i 30 j</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/mul ["count", 15, 2, "i"]</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.max,
            returns: 'maximum value of the set of values',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'values to find the max',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.LIST],
                    isRequired: true,
                    acceptsMultiple: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Returns the maximum value of the set of values and passes the result down the pipe.
            </div>
            <div>
                Can use variable names, or a JSON array consisting of numbers and variables (with quotes).
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/max 10 i 30 j</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/max ["count", 15, 2, "i"]</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.min,
            returns: 'minimum value of the set of values',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'values to find the min',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.LIST],
                    isRequired: true,
                    acceptsMultiple: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Returns the minimum value of the set of values and passes the result down the pipe.
            </div>
            <div>
                Can use variable names, or a JSON array consisting of numbers and variables (with quotes).
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/min 10 i 30 j</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/min ["count", 15, 2, "i"]</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.sub,
            returns: 'difference of the provided values',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'values to subtract, starting form the first provided value',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME, ARGUMENT_TYPE.LIST],
                    isRequired: true,
                    acceptsMultiple: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a subtraction of the set of values and passes the result down the pipe.
            </div>
            <div>
                Can use variable names, or a JSON array consisting of numbers and variables (with quotes).
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/sub i 5</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/sub ["count", 4, "i"]</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.div,
            returns: 'result of division',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'dividend',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
                SlashCommandArgument.fromProps({
                    description: 'divisor',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a division of two values and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/div 10 i</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.mod,
            returns: 'result of modulo operation',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'dividend',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
                SlashCommandArgument.fromProps({
                    description: 'divisor',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a modulo operation of two values and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/mod i 2</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.pow,
            returns: 'result of power operation',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'base',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
                SlashCommandArgument.fromProps({
                    description: 'exponent',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a power operation of two values and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/pow i 2</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.sin,
            returns: 'sine of the provided value',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a sine operation of a value and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/sin i</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.cos,
            returns: 'cosine of the provided value',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a cosine operation of a value and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/cos i</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.log,
            returns: 'log of the provided value',
            namedArgumentList: [],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a logarithm operation of a value and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/log i</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.abs,
            returns: 'absolute value of the provided value',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs an absolute value operation of a value and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/abs i</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.sqrt,
            returns: 'square root of the provided value',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Performs a square root operation of a value and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/sqrt i</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.round,
            returns: 'rounded value',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [ARGUMENT_TYPE.NUMBER, ARGUMENT_TYPE.VARIABLE_NAME],
                    isRequired: true,
                    enumProvider: commonEnumProviders.numbersAndVariables,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Rounds a value and passes the result down the pipe.
                Can use variable names.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/round i</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.len,
            returns: 'length of the provided value',
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [
                        ARGUMENT_TYPE.STRING,
                        ARGUMENT_TYPE.NUMBER,
                        ARGUMENT_TYPE.LIST,
                        ARGUMENT_TYPE.DICTIONARY,
                    ],
                    isRequired: true,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Gets the length of a value and passes the result down the pipe.
                <ul>
                    <li>
                        For strings, returns the number of characters.
                    </li>
                    <li>
                        For lists and dictionaries, returns the number of elements.
                    </li>
                    <li>
                        For numbers, returns the number of digits (including the sign and decimal point).
                    </li>
                </ul>
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/len Lorem ipsum | /echo</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.sort,
            returns: 'the sorted list or dictionary keys',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'keysort',
                    description: 'whether to sort by key or value; ignored for lists',
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    enumList: ['true', 'false'],
                    defaultValue: 'true',
                }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'value',
                    typeList: [
                        ARGUMENT_TYPE.STRING,
                        ARGUMENT_TYPE.NUMBER,
                        ARGUMENT_TYPE.LIST,
                        ARGUMENT_TYPE.DICTIONARY,
                    ],
                    isRequired: true,
                    forceEnum: false,
                }),
            ],
            helpString: `
            <div>
                Sorts a list or dictionary in ascending order and passes the result down the pipe.
                <ul>
                    <li>
                        For lists, returns the list sorted by value.
                    </li>
                    <li>
                        For dictionaries, returns the ordered list of keys after sorting. Setting keysort=false means keys are sorted by associated value.
                    </li>
                </ul>
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/sort [5,3,4,1,2] | /echo</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/sort keysort=false {"a": 1, "d": 3, "c": 2, "b": 5} | /echo</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.rand,
            returns: 'random number',
            namedArgumentList: [
                new SlashCommandNamedArgument(
                    'from',
                    'starting value for the range (inclusive)',
                    [ARGUMENT_TYPE.NUMBER],
                    false,
                    false,
                    '0',
                ),
                new SlashCommandNamedArgument(
                    'to',
                    'ending value for the range (inclusive)',
                    [ARGUMENT_TYPE.NUMBER],
                    false,
                    false,
                    '1',
                ),
                new SlashCommandNamedArgument(
                    'round',
                    'rounding method for the result',
                    [ARGUMENT_TYPE.STRING],
                    false,
                    false,
                    null,
                    ['round', 'ceil', 'floor'],
                ),
            ],
            helpString: `
            <div>
                Returns a random number between <code>from</code> and <code>to</code> (inclusive).
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/rand</code></pre>
                        Returns a random number between 0 and 1.
                    </li>
                    <li>
                        <pre><code class="language-stscript">/rand 10</code></pre>
                        Returns a random number between 0 and 10.
                    </li>
                    <li>
                        <pre><code class="language-stscript">/rand from=5 to=10</code></pre>
                        Returns a random number between 5 and 10.
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.var,
            returns: 'the variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name; forces setting the variable, even if no value is provided',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    enumProvider: commonEnumProviders.variables('scope'),
                    forceEnum: false,
                }),
                new SlashCommandNamedArgument(
                    'index',
                    'optional index for list or dictionary',
                    [ARGUMENT_TYPE.NUMBER],
                    false, // isRequired
                    false, // acceptsMultiple
                ),
                SlashCommandNamedArgument.fromProps({
                    name: 'as',
                    description: 'change the type of the value when used with index',
                    forceEnum: true,
                    enumProvider: commonEnumProviders.types,
                    isRequired: false,
                    defaultValue: 'string',
                }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    enumProvider: commonEnumProviders.variables('scope'),
                    forceEnum: false,
                }),
                new SlashCommandArgument(
                    'variable value',
                    [
                        ARGUMENT_TYPE.STRING,
                        ARGUMENT_TYPE.NUMBER,
                        ARGUMENT_TYPE.BOOLEAN,
                        ARGUMENT_TYPE.LIST,
                        ARGUMENT_TYPE.DICTIONARY,
                        ARGUMENT_TYPE.CLOSURE,
                    ],
                    false, // isRequired
                    false, // acceptsMultiple
                ),
            ],
            helpString: `
            <div>
                Get or set a variable. Use <code>index</code> to access elements of a JSON-serialized list or dictionary.
                To convert the value to a specific JSON type when using with <code>index</code>, use the <code>as</code> argument.
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/let x foo | /var x foo bar | /var x | /echo</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/let x foo | /var key=x foo bar | /var x | /echo</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/let x {} | /var index=cool as=number x 1337 | /echo {{var::x}}</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands.let,
            returns: 'the variable value',
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'key',
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    enumProvider: commonEnumProviders.variables('scope'),
                    forceEnum: false,
                }),
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'variable name',
                    typeList: [ARGUMENT_TYPE.VARIABLE_NAME],
                    enumProvider: commonEnumProviders.variables('scope'),
                    forceEnum: false,
                }),
                new SlashCommandArgument('variable value', [
                    ARGUMENT_TYPE.STRING,
                    ARGUMENT_TYPE.NUMBER,
                    ARGUMENT_TYPE.BOOLEAN,
                    ARGUMENT_TYPE.LIST,
                    ARGUMENT_TYPE.DICTIONARY,
                    ARGUMENT_TYPE.CLOSURE,
                ]),
            ],
            helpString: `
            <div>
                Declares a new variable in the current scope.
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/let x foo bar | /echo {{var::x}}</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/let key=x foo bar | /echo {{var::x}}</code></pre>
                    </li>
                    <li>
                        <pre><code class="language-stscript">/let y</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands['closure-serialize'],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'the closure to serialize',
                    typeList: [ARGUMENT_TYPE.CLOSURE],
                    isRequired: true,
                }),
            ],
            returns: 'serialized closure as string',
            helpString: `
            <div>
                Serialize a closure as text that can be stored in global and chat variables.
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/closure-serialize {: x=1 /echo x is {{var::x}} and y is {{var::y}} :} |\n/setvar key=myClosure</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...commands['closure-deserialize'],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'serialized closure',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: true,
                }),
            ],
            returns: 'deserialized closure',
            helpString: `
            <div>
                Deserialize a closure from text.
            </div>
            <div>
                <strong>Examples:</strong>
                <ul>
                    <li>
                        <pre><code class="language-stscript">/closure-deserialize {{getvar::myClosure}} |\n/let myClosure {{pipe}} |\n/let y bar |\n/:myClosure x=foo</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );
}
