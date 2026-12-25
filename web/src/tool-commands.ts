import { returnCommandValue } from '#shared/slash-commands/returns.js';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.js';
import { SlashCommandScope } from '#shared/slash-commands/SlashCommandScope.js';
import { isTrueBoolean } from '#shared/strings.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { CommandHost } from './command-host.ts';
import type { prepareCommands } from './commands.ts';
import { extensionHost } from './extension-host.svelte.ts';
import { fields, string } from './fields.ts';

type Run = ReturnType<typeof prepareCommands>;
export type ToolRunner = (closure: SlashCommandClosure) => Promise<string>;
type Definition = {
    type: 'function';
    function: { name: string; description: string; parameters: unknown };
};
type Tool = {
    definition: Definition;
    displayName: string;
    stealth: boolean;
    action: SlashCommandClosure | string;
    formatMessage?: SlashCommandClosure;
    shouldRegister?: SlashCommandClosure;
};

// Registrations survive a chat switch. Keep the script and its lexical scope,
// but leave the registering chat's command callbacks and controller behind.
const tools = new Map<string, Tool>();
let imagePrompt: string | undefined;

export function hasTools() {
    return tools.size > 0;
}

export function initTools(saved: Settings) {
    const extensions = fields(saved.extension_settings);
    const disabled = extensions.disabledExtensions;
    const sd = fields(extensions.sd);
    const enabled =
        extensionHost.enabled &&
        sd.function_tool &&
        !(Array.isArray(disabled) && disabled.includes('stable-diffusion'));
    // The image extension stores the tool's prompt description under generation mode -2.
    const prompt = enabled
        ? string(fields(sd.prompts)[-2]) ||
          'The text prompt used to generate the image. Must represent an exhaustive description of the desired image that will allow an artist or a photographer to perfectly recreate it.'
        : undefined;
    // A settings refresh must not undo /tools-unregister or a scripted replacement.
    if (imagePrompt === prompt) return;
    imagePrompt = prompt;
    const name = 'GenerateImage';
    if (!prompt) {
        tools.delete(name);
        return;
    }
    tools.set(name, {
        displayName: 'Generate Image',
        stealth: false,
        definition: {
            type: 'function',
            function: {
                name,
                description:
                    'Generate an image from a given text prompt. Use when a user asks to generate an image, imagine a concept or an item, send a picture of a scene, a selfie, etc.',
                parameters: {
                    $schema: 'http://json-schema.org/draft-04/schema#',
                    type: 'object',
                    properties: { prompt: { type: 'string', description: prompt } },
                    required: ['prompt'],
                },
            },
        },
        action: 'Image generation is not available in this version.',
    });
}

function capture(script: SlashCommandClosure) {
    const closure = new SlashCommandClosure();
    closure.rawText = script.rawText;
    closure.parserFlags = script.parserFlags;
    closure.scope = script.scope.getCopy();
    return closure;
}

export function toolRunner(run: Run): ToolRunner {
    const rebind = (script: SlashCommandClosure) => run.parse(script.rawText, { _parserFlags: script.parserFlags });
    return async (script) => {
        const closure = rebind(script);
        closure.scope = script.scope.getCopy();
        // /run and custom macros can reach helpers declared outside the tool.
        // Rebind just those closures, keeping lexical variable writes shared.
        const parent = script.scope.parent;
        if (parent) {
            const helpers = new SlashCommandScope(parent);
            for (let scope: SlashCommandScope | null | undefined = parent; scope; scope = scope.parent) {
                for (const [key, value] of Object.entries(scope.variables)) {
                    if (value instanceof SlashCommandClosure && helpers.getVariable(key) === value)
                        helpers.letVariable(key, rebind(value));
                }
            }
            const macros = parent.macroList;
            for (const { key, value } of macros) {
                if (value instanceof SlashCommandClosure && macros.find((m) => m.key === key)?.value === value)
                    helpers.setMacro(key, rebind(value));
            }
            closure.scope.parent = helpers;
        }
        const { pipe } = await closure.execute();
        run.checkMacros();
        return typeof pipe === 'string' ? pipe : (JSON.stringify(pipe) ?? '');
    };
}

function withArguments(script: SlashCommandClosure, parameters: unknown) {
    const closure = script.getCopy();
    function assign(values: object, prefix: string) {
        for (const [key, value] of Object.entries(values)) {
            const name = prefix + '.' + key;
            if (value !== null && typeof value === 'object') {
                if (Array.isArray(value)) closure.scope.letVariable(name, JSON.stringify(value));
                assign(value, name);
            } else closure.scope.letVariable(name, value);
        }
    }
    const args = parameters === '' ? {} : typeof parameters === 'string' ? JSON.parse(parameters) : parameters;
    if (args !== null && typeof args === 'object') assign(args, 'arg');
    else if (args !== undefined) closure.scope.letVariable('arg', args);
    return closure;
}

export async function toolDefinitions(run: ToolRunner) {
    const definitions: Definition[] = [];
    for (const tool of [...tools.values()]) {
        if (tool.shouldRegister && !isTrueBoolean(await run(tool.shouldRegister))) continue;
        definitions.push(tool.definition);
    }
    return definitions;
}

export function toolDetails(name: string) {
    const tool = tools.get(name);
    return { displayName: tool?.displayName || name, stealth: !!tool?.stealth };
}

export async function invokeTool(
    name: string,
    parameters: unknown,
    run: ToolRunner | undefined,
    notify?: (message: string) => void,
) {
    const tool = tools.get(name);
    if (!tool || !run) {
        notify?.('Invoked unknown tool: ' + name);
        throw new Error(`No tool with the name "${name}" has been registered.`);
    }
    if (notify) {
        let message = 'Invoking tool: ' + (tool.displayName || name);
        if (tool.formatMessage) {
            try {
                message = await run(withArguments(tool.formatMessage, parameters));
            } catch {
                message = 'Invoking tool: ' + name;
            }
        }
        notify(message);
    }
    return typeof tool.action === 'string' ? tool.action : run(withArguments(tool.action, parameters));
}

export function toolCommands(host: CommandHost, run: Run): SlashCommand[] {
    return [
        {
            name: 'tools-list',
            aliases: ['tool-list'],
            namedArgumentList: [{ name: 'return' }],
            callback(args) {
                const type = String(args.return ?? 'popup-html')
                    .trim()
                    .toLowerCase();
                const list = Array.from(tools.values(), (tool) => tool.definition);
                const text = list
                    .map(
                        ({ function: fn }) =>
                            `<div><b>${fn.name}</b></div><div><small>${fn.description}</small></div><pre class="justifyLeft wordBreakAll"><code class="flex padding5">${JSON.stringify(fn.parameters, null, 2)}</code></pre><hr>`,
                    )
                    .join('\n\n');
                return returnCommandValue(type, list, text, host.output);
            },
        },
        {
            name: 'tools-invoke',
            aliases: ['tool-invoke'],
            namedArgumentList: [{ name: 'parameters' }],
            async callback({ parameters }, name) {
                return invokeTool(String(name), parameters, toolRunner(run));
            },
        },
        {
            name: 'tools-register',
            aliases: ['tool-register'],
            namedArgumentList: [
                'name',
                'description',
                'parameters',
                'displayName',
                'formatMessage',
                'shouldRegister',
                'stealth',
            ].map((name) => ({ name })),
            callback({ name, description, parameters, displayName, formatMessage, shouldRegister, stealth }, action) {
                if (!(action instanceof SlashCommandClosure))
                    throw new Error('The unnamed argument must be a closure.');
                if (typeof name !== 'string' || !name)
                    throw new Error('The "name" argument must be a non-empty string.');
                if (typeof description !== 'string' || !description)
                    throw new Error('The "description" argument must be a non-empty string.');
                let schema: unknown;
                try {
                    schema = JSON.parse(typeof parameters === 'string' ? parameters : '');
                } catch {
                    throw new Error('The "parameters" argument must be a JSON-serialized object.');
                }
                if (displayName && typeof displayName !== 'string')
                    throw new Error('The "displayName" argument must be a string.');
                if (formatMessage && !(formatMessage instanceof SlashCommandClosure))
                    throw new Error('The "formatMessage" argument must be a closure.');
                if (shouldRegister && !(shouldRegister instanceof SlashCommandClosure))
                    throw new Error('The "shouldRegister" argument must be a closure.');
                tools.set(name, {
                    definition: { type: 'function', function: { name, description, parameters: schema } },
                    displayName: displayName || name,
                    stealth: isTrueBoolean(String(stealth)),
                    action: capture(action),
                    formatMessage: formatMessage instanceof SlashCommandClosure ? capture(formatMessage) : undefined,
                    shouldRegister: shouldRegister instanceof SlashCommandClosure ? capture(shouldRegister) : undefined,
                });
                return '';
            },
        },
        {
            name: 'tools-unregister',
            aliases: ['tool-unregister'],
            namedArgumentList: [],
            callback(_, name) {
                if (typeof name !== 'string' || !name)
                    throw new Error('The unnamed argument must be a non-empty string.');
                tools.delete(name);
                return '';
            },
        },
    ];
}
