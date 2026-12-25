import { test, expect } from '../util/e2e-fixtures.ts';
import { restoreGoldenData } from './golden-utils.ts';
import { openScriptChat, scriptChat as title, scriptHosts } from './vite-prompts.ts';

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`parser, scopes and closures (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url);
        await openScriptChat(page, open);
        const result = await page.evaluate(
            async ({ preview, title }) => {
                const root = preview ? '/shared/engine/' : '#shared/';
                if (preview) {
                    // Use the Svelte interface's own macro host in the test build.
                    const { beginMacros }: typeof import('../../web/src/chat-macros.ts') = await import(
                        root + 'preview/chat-macros.js'
                    );
                    const { loadSolo }: typeof import('../../web/src/solo.ts') = await import(root + 'preview/solo.js');
                    beginMacros(await loadSolo('Vela.png', {}, {}), [], title, 'edit');
                }
                const path = root + 'slash-commands/';
                const { SlashCommandParser }: typeof import('#shared/slash-commands/SlashCommandParser.js') =
                    await import(
                        preview ? path + 'SlashCommandParser.js' : '/scripts/slash-commands/SlashCommandParser.js'
                    );
                const { SlashCommandScope }: typeof import('#shared/slash-commands/SlashCommandScope.js') =
                    await import(path + 'SlashCommandScope.js');
                const {
                    SlashCommandBreakController,
                }: typeof import('#shared/slash-commands/SlashCommandBreakController.js') = await import(
                    path + 'SlashCommandBreakController.js'
                );
                const parser = new SlashCommandParser();
                const { registerCommand }: typeof import('#shared/slash-commands/SlashCommand.js') = await import(
                    path + 'SlashCommand.js'
                );
                const calls: unknown[] = [];
                const record: import('#shared/slash-commands/SlashCommand.js').SlashCommand = {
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
            },
            { preview: !open, title },
        );
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('command-parser.json');
    });
}
