import { inputs } from './runtime.js';
import { MacroRegistry, MacroCategory, MacroValueType } from './MacroRegistry.js';

/** @typedef {import('./MacroEnv.types.js').MacroEnv} MacroEnv */

/**
 * Registers macros that mostly act as simple accessors to MacroEnv fields
 * (names, character card fields, system metadata, extras) or basic
 * environment flags.
 */
export function registerEnvMacros() {
    const register = MacroRegistry.registerFrom('env-macros.js');
    // Names and participant macros (from MacroEnv.names)
    register('user', {
        category: MacroCategory.NAMES,
        description: 'Your current Persona username.',
        returns: 'Persona username.',
        handler: ({ env }) => env.names.user,
    });

    register('char', {
        category: MacroCategory.NAMES,
        description: "The character's name.",
        returns: 'Character name.',
        handler: ({ env }) => env.names.char,
    });

    register('group', {
        aliases: [{ alias: 'charIfNotGroup', visible: false }],
        category: MacroCategory.NAMES,
        description:
            'Comma-separated list of group member names (including muted) or the character name in solo chats.',
        returns: 'List of group member names.',
        handler: ({ env }) => env.names.group ?? '',
    });

    register('groupNotMuted', {
        category: MacroCategory.NAMES,
        description: 'Comma-separated list of group member names excluding muted members.',
        returns: 'List of group member names excluding muted members.',
        handler: ({ env }) => env.names.groupNotMuted ?? '',
    });

    register('notChar', {
        category: MacroCategory.NAMES,
        description: 'Comma-separated list of all participants except the current speaker.',
        returns: 'List of all participants except the current speaker.',
        handler: ({ env }) => env.names.notChar ?? '',
    });

    // Character card field macros (from MacroEnv.character)
    register('charPrompt', {
        category: MacroCategory.CHARACTER,
        description: "The character's Main Prompt override.",
        returns: 'Character Main Prompt override.',
        handler: ({ env }) => env.character.charPrompt ?? '',
    });

    register('charInstruction', {
        aliases: [{ alias: 'charJailbreak', visible: false }],
        category: MacroCategory.CHARACTER,
        description: "The character's Post-History Instructions override.",
        returns: 'Character Post-History Instructions override.',
        handler: ({ env }) => env.character.charInstruction ?? '',
    });

    register('charDescription', {
        aliases: [{ alias: 'description' }],
        category: MacroCategory.CHARACTER,
        description: "The character's description.",
        returns: 'Character description.',
        handler: ({ env }) => env.character.description ?? '',
    });

    register('charPersonality', {
        aliases: [{ alias: 'personality' }],
        category: MacroCategory.CHARACTER,
        description: "The character's personality.",
        returns: 'Character personality.',
        handler: ({ env }) => env.character.personality ?? '',
    });

    register('charScenario', {
        aliases: [{ alias: 'scenario' }],
        category: MacroCategory.CHARACTER,
        description: "The character's scenario.",
        returns: 'Character scenario.',
        handler: ({ env }) => env.character.scenario ?? '',
    });

    register('persona', {
        category: MacroCategory.CHARACTER,
        description: 'Your current Persona description.',
        returns: 'Persona description.',
        handler: ({ env }) => env.character.persona ?? '',
    });

    register('mesExamplesRaw', {
        category: MacroCategory.CHARACTER,
        description: 'Unformatted dialogue examples from the character card.',
        returns: 'Unformatted dialogue examples.',
        handler: ({ env }) => env.character.mesExamplesRaw ?? '',
    });

    register('mesExamples', {
        category: MacroCategory.CHARACTER,
        description: "The character's dialogue examples, each block starting with <START>.",
        returns: 'Formatted dialogue examples.',
        handler: ({ env }) => inputs.parseMesExamples(env.character.mesExamplesRaw ?? '').join(''),
    });

    register('charDepthPrompt', {
        category: MacroCategory.CHARACTER,
        description: "The character's @ Depth Note.",
        returns: 'Character @ Depth Note.',
        handler: ({ env }) => env.character.charDepthPrompt ?? '',
    });

    register('charCreatorNotes', {
        aliases: [{ alias: 'creatorNotes' }],
        category: MacroCategory.CHARACTER,
        description: 'Creator notes from the character card.',
        returns: 'Creator notes.',
        handler: ({ env }) => env.character.creatorNotes ?? '',
    });

    register('charFirstMessage', {
        aliases: [{ alias: 'greeting' }],
        category: MacroCategory.CHARACTER,
        unnamedArgs: [
            {
                name: 'index',
                optional: true,
                defaultValue: '0',
                type: MacroValueType.INTEGER,
                description:
                    '0-based index. 0 (default) returns the main greeting, 1 and up return alternate greetings.',
            },
        ],
        description:
            "The character's first message / greeting. Optionally specify an index to access alternate greetings.",
        returns: 'Character greeting at the given index, or empty string if out of bounds.',
        exampleUsage: ['{{greeting}}', '{{greeting::0}}', '{{greeting::1}}'],
        handler: ({ env, unnamedArgs: [index] }) => {
            const i = Number(index ?? 0);
            if (i === 0) return env.character.firstMessage ?? '';
            const altGreetings = env.character.alternateGreetings;
            if (!Array.isArray(altGreetings)) return '';
            return altGreetings[i - 1] ?? '';
        },
    });

    // Character version macros (legacy variants and documented {{charVersion}})
    register('charVersion', {
        aliases: [
            { alias: 'version', visible: false }, // Legacy alias
            { alias: 'char_version', visible: false }, // Legacy underscore variant
        ],
        category: MacroCategory.CHARACTER,
        description: "The character's version number.",
        returns: 'Character version number.',
        handler: ({ env }) => env.character.version ?? '',
    });

    // System / env extras macros (from MacroEnv.system / MacroEnv.extra)
    register('model', {
        category: MacroCategory.STATE,
        description: 'Model name for the currently selected API (Chat Completion or Chat Completion).',
        returns: 'Model name.',
        handler: ({ env }) => env.system.model ?? '',
    });

    register('original', {
        category: MacroCategory.CHARACTER,
        description: 'Original message content for {{original}} substitution in character prompt overrides.',
        returns: 'Original message content.',
        handler: ({ env, rawOriginal }) => env.functions.original?.() ?? rawOriginal,
    });

    // Device / environment macros
    register('isMobile', {
        category: MacroCategory.STATE,
        description: '"true" if currently running in a mobile environment, "false" otherwise.',
        returns: 'Whether the environment is mobile.',
        returnType: MacroValueType.BOOLEAN,
        handler: () => String(inputs.isMobile()),
    });
}
