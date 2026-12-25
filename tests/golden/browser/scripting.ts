import { permission } from '../../../web/src/regex-script.ts';
import { regex_placement, runRegexScript } from '#shared/regex.ts';
import { attachCommands } from '../../../web/src/command-host.ts';
import { Connection } from '../../../web/src/connection.svelte.ts';
import { ChatSession } from '../../../web/src/chat-session.svelte.ts';
import { SlashCommandParser } from '#shared/slash-commands/SlashCommandParser.ts';
import { SlashCommandScope } from '#shared/slash-commands/SlashCommandScope.ts';
import { SlashCommandBreakController } from '#shared/slash-commands/SlashCommandBreakController.ts';
import { registerCommand, type SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { MacroRegistry } from '#shared/macros/MacroRegistry.ts';
import { substituteParams as expand } from '#shared/macros/macro-system.ts';
import { prepareCommands } from '../../../web/src/commands.ts';
import { beginMacros } from '../../../web/src/chat-macros.ts';
import { fields, chatRegex } from '../../../web/src/solo.ts';
import { context } from './context.ts';

export async function parser() {
    const { solo, file } = await context();
    beginMacros(solo, [], file, 'edit');
    const parser = new SlashCommandParser();
    const calls: unknown[] = [];
    const record: SlashCommand = {
        name: 'record',
        namedArgumentList: [{ name: 'tag', acceptsMultiple: true }],
        callback: ({ tag }, value) => {
            calls.push({ tag, value });
            return Array.isArray(value) ? value.join('/') : value;
        },
    };
    registerCommand(parser.commands, { ...record, aliases: ['alias'] });
    registerCommand(parser.commands, {
        ...record,
        name: 'split',
        splitUnnamedArgument: true,
    });
    registerCommand(parser.commands, {
        name: 'remember',
        namedArgumentList: [],
        callback: ({ _scope }, value) => {
            if (typeof value !== 'string') throw new Error('Expected text');
            _scope.setVariable('saved', value);
            return value;
        },
    });
    const closure = parser.parse(
        '/parser-flag STRICT_ESCAPING on | /split tag="one two" tag=three "a b" c\\|d | /alias | /record {{pipe}}! || /record | ' +
            '/record {: who={{char}} /remember {: /record {{var::who}} saw {{var::saved}} :}() :}() | ' +
            '/break {{var::saved}} | /record unreachable',
    );
    const parent = new SlashCommandScope(null);
    parent.letVariable('saved', 'the moon');
    closure.scope.parent = parent;
    closure.breakController = new SlashCommandBreakController();
    const { pipe, isBreak } = await closure.execute();
    try {
        parser.parse('/record first |\n /missing');
    } catch (error) {
        if (!(error instanceof Error)) throw error;
        return { calls, pipe, isBreak, saved: parent.getVariable('saved'), error: error.message };
    }
    throw new Error('Expected an unknown command error');
}

export async function variables(scripts: string[]) {
    const { solo, file } = await context();
    const pipes = [];
    const run = prepareCommands(
        solo,
        [],
        file,
        async () => {},
        () => undefined,
    );
    for (const script of scripts) pipes.push((await run.execute(script)).pipe);
    return { pipes, local: solo.metadata.variables, global: run.globals };
}

export async function macroBehavior() {
    const { solo, chat, file } = await context();
    const { globals: global } = beginMacros(solo, chat, file, 'script', {}, '', () => '0');
    // Keep the historical source labels in the recording after combining the two prompt modules.
    const order = MacroRegistry.getAllMacros({ excludeAliases: true })
        .filter(({ name }) => !builtInMacro(name))
        .map(
            ({ name, source }) =>
                name +
                ' @ ' +
                (name.endsWith('Note')
                    ? 'scripts/authors-note.js'
                    : name.startsWith('reasoning')
                      ? 'scripts/reasoning.js'
                      : source.name),
        );
    const pick = '{{pick::pine::ash::elm}}';
    const text = pick + ' / {{if true}}' + pick + '{{/if}} / {{reverse::' + pick + '}}';
    const picks = [expand(text), expand(text)];
    solo.metadata.pick_reroll_seed = 41;
    picks.push(expand(text));

    const variables = [
        expand('{{setvar::tide::3}}{{.tide++}}/{{.tide += 5}}{{getvar::tide}}'),
        expand('{{$wind = 0}}{{$wind ??= {{.tide++}}}} / {{$wind ||= {{.tide++}}}}'),
        expand('{{if .tide}}{{incglobalvar::wind}}{{else}}{{incvar::unused}}{{/if}}'),
        expand('{{setvarindex::boats::0::red}}{{addvar::boats::blue}}{{getvarkey::boats::1}}'),
        expand('{{setglobalvarkey::port::name::West}}{{getglobalvarindex::port::name}}'),
        expand('{{setvar::gone::1}}{{flushvar::gone}}{{varexists::gone}}'),
    ];
    const local = fields(solo.metadata.variables);

    const expressions = [
        expand('{{char}} / {{user}} / {{group}} / {{notChar}} / {{model}}'),
        expand('{{original}}|{{original}}|{{dynamic}}|{{DYNAMIC}}', {
            original: 'one',
            dynamicMacros: { Dynamic: 'two' },
            postProcessFn: (s) => '[' + s + ']',
        }),
        expand('{{greeting}} / {{charDescription}} / {{persona}}'),
        expand('{{charDescription}} / {{char}}', { name2Override: 'Guest', replaceCharacterCard: false }),
        expand('{{lastMessageId}} / {{lastCharMessage}} / {{allChatRange}} / {{currentSwipeId}}'),
        expand('{{firstDisplayedMessageId}} / {{isodate}} / {{time::UTC-2}} / {{idleDuration}}'),
        expand('{{maxPrompt}} / {{maxContext}} / {{maxResponse}} / {{isMobile}} / {{hasExtension::memory}}'),
    ];
    const warnings: unknown[] = [];
    const warn = console.warn;
    try {
        console.warn = (label, message, details) => {
            if (label === '[Macro] Warning:') {
                const { macroName, range, raw, phase, issues } = details;
                warnings.push({ message, macroName, range, raw, phase, issues });
            } else warn(label, message, details);
        };
        expressions.push(expand('bad {{space::blue}} / {{roll::bad}} / {{unknownName}}'));
    } finally {
        console.warn = warn;
    }
    return {
        order,
        picks,
        context: expressions,
        variables,
        local: { tide: local.tide, boats: local.boats, gone: local.gone, unused: local.unused },
        global: { wind: global.wind, port: global.port },
        warnings,
    };
}

function builtInMacro(name: string) {
    return [
        'summary',
        'charPrefix',
        'charNegativePrefix',
        'defaultExpression',
        'availableExpressions',
        'lastExpression',
    ].includes(name);
}

async function commands() {
    const { solo, saved, chat, file } = await context();
    const run = prepareCommands(
        solo,
        chat,
        file,
        async () => {},
        () => '0',
    );
    const target = { file, avatar: solo.card.avatar };
    const session = new ChatSession(file, file, solo.name2, chat, solo.metadata);
    const connection = new Connection();
    await connection.load();
    const noop = async () => {};
    const shell = {
        opened: noop,
        choosePersona: async () => '',
        show: noop,
        editCharacter: noop,
        refresh: noop,
        showChats: noop,
        closeDrawer: noop,
    };
    attachCommands(run, solo, session, connection, shell, {
        view: {
            target,
            shell,
            connection,
            output: noop,
            displayed: () => '0',
            reasoningVisibility: noop,
            reveal: noop,
        },
        autoStack: [],
        current: () => session,
        saveChat: noop,
        flush: noop,
        switchChat: noop,
        signal: new AbortController().signal,
        settings: saved,
    });
    return { run, solo, saved };
}

// Disabled built-ins now stay registered. Keep their historical grouping in
// the recording, and include each alias in the group of its target.
function formatInventory(lines: string[], builtIn: (name: string) => boolean) {
    const core: string[] = [];
    const extra: string[] = [];
    for (const line of lines.sort()) {
        const [key, target] = line.split(' -> ');
        (builtIn(target ?? key) ? extra : core).push(line);
    }
    return ['[core]', ...core, '', '[built-ins]', ...extra, ''].join('\n');
}

export async function inventory() {
    const { run } = await commands();
    const commandsList = Object.entries(run.parser.commands).map(([key, { name }]) =>
        key === name ? key : key + ' -> ' + name,
    );
    // Directives are handled by the parser before it looks up command callbacks.
    run.parser.parse('// note | /# note | /parser-flag STRICT_ESCAPING on | /breakpoint | /break');
    for (const { name } of run.parser.commandIndex) commandsList.push(name === '#' ? '# -> /' : name);
    const macros = MacroRegistry.getAllMacros().map(({ name, aliasOf }) => (aliasOf ? name + ' -> ' + aliasOf : name));
    const builtIns =
        /^(caption|count|db|expression|imagine|import|list-gallery|profile|qr|regex|show-gallery|speak|summarize|vector)(-|$)/;
    return {
        commands: formatInventory(commandsList, (name) => builtIns.test(name)),
        macros: formatInventory(macros, builtInMacro),
    };
}

export async function regexScripts() {
    const { run, solo, saved } = await commands();
    const manual = (await run.execute('/regex name=Card lantern')).pipe;
    const { avatar } = solo.card;
    const key = solo.settings.preset_settings_openai;
    let settings = saved;
    function apply(card: boolean, preset: boolean) {
        settings = permission(settings, 'scoped', avatar).change(card);
        settings = permission(settings, 'preset', key).change(preset);
        return chatRegex(solo, settings).getRegexedString('lantern', regex_placement.USER_INPUT);
    }
    const neither = apply(false, false);
    const card = apply(true, false);
    const both = apply(true, true);
    const preset = apply(false, true);
    fields(solo.metadata.variables).pattern = 'a.b';
    const global = solo.regex.getRegexScripts().find((script) => script.id === 'global');
    if (!global) throw new Error('Missing global script');
    const captures = [0, 1, 2].map((substituteRegex) =>
        runRegexScript(
            {
                ...global,
                findRegex: '/(?<word>Ivy: {{getvar::pattern}})/g',
                replaceString: '$<word> ($1) {{char}}',
                trimStrings: ['{{char}}: '],
                substituteRegex,
            },
            'Ivy: axb, Ivy: a.b',
            { characterOverride: 'Ivy' },
        ),
    );
    return { manual, scripts: { neither, card, both, preset, captures } };
}
