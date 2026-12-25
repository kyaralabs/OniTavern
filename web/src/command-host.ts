import { registerCommand } from '#shared/slash-commands/SlashCommand.js';
import { getCharacter, listCharacters } from './characters.ts';
import { chatRegex, completionSettings, fields } from './solo.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import type { Connection } from './connection.svelte.ts';
import type { prepareCommands } from './commands.ts';
import { replyFormatting } from './reply-formatting.ts';
import { messageCommands } from './message-commands.ts';
import { detailCommands } from './detail-commands.ts';
import { promptCommands } from './prompt-commands.ts';
import { generationCommands } from './generation-commands.ts';
import { injectionCommands } from './script-injections.ts';
import type { CommandOutput } from '#shared/slash-commands/returns.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { ChatRows } from './chat.ts';
import type { Character } from './characters.ts';
import type { MacroContext, Solo } from './solo.ts';

export type CommandHost = {
    solo: MacroContext;
    settings: Settings;
    messages: ChatRows;
    file: string;
    files: File[];
    output: CommandOutput;
    signal: AbortSignal;
    resolveVariable: (name: string) => string;
    changed: (lastOnly?: boolean) => void;
    saveSettings: (next: Settings) => Promise<void>;
    promptSettings: () => Settings;
    resume: () => void;
    ephemeral: Set<string>;
    generationEnded: () => void;
    setInput: (text: string) => void;
    confirm: (text: string) => Promise<boolean>;
    deleteFrom: () => Promise<number | undefined>;
    reasoningVisibility: (start: number, end: number, open?: boolean) => Promise<void>;
    saveChat: () => Promise<void>;
    forceSave: () => Promise<void>;
    regex: () => Solo['regex'];
    findCharacter: (name: string) => Promise<Character | undefined>;
};

export function attachCommands(
    run: ReturnType<typeof prepareCommands>,
    solo: MacroContext,
    chat: ChatSession,
    connection: Connection,
    settings: Settings,
    signal: AbortSignal,
    output: CommandOutput,
    reasoningVisibility: CommandHost['reasoningVisibility'],
    saveChat: () => Promise<void>,
) {
    const { messages, file } = chat;
    let regex: Solo['regex'] | undefined;
    let greeting = messages[0];
    const host: CommandHost = {
        solo,
        settings,
        messages,
        file,
        signal,
        output,
        reasoningVisibility,
        get files() {
            return chat.files;
        },
        set files(files) {
            chat.files = files;
        },
        resolveVariable: run.resolveVariable,
        resume: run.resume,
        regex: () => (regex ??= chatRegex(solo, host.settings)),
        async findCharacter(name) {
            const matches = (card: Pick<Character, 'name' | 'avatar'>) =>
                !name ||
                card.avatar === name ||
                card.avatar === name + '.png' ||
                card.name.localeCompare(name, undefined, { sensitivity: 'base' }) === 0;
            const member = (solo.groupContext?.members ?? [solo.card]).find(matches);
            if (member) return member;
            const cards = await listCharacters(signal);
            const match =
                cards.find((card) => card.avatar === name || card.avatar === name + '.png') ?? cards.find(matches);
            return match && getCharacter(match.avatar, signal);
        },
        changed(lastOnly = false) {
            if (run.writes) run.writes.local = true;
            if (lastOnly) return chat.refreshReply();
            const first = messages[0];
            const expanded = first && first === greeting && chat.visible[0];
            chat.visible = [...messages];
            if (expanded && first.mes !== expanded.mes) chat.visible[0] = { ...first, mes: expanded.mes };
            greeting = first;
        },
        ephemeral: chat.ephemeral,
        generationEnded() {
            if (chat.clearEphemeral() && run.writes) run.writes.local = true;
        },
        setInput: (text) => {
            chat.draft = text;
        },
        confirm: async (text) => window.confirm(text),
        async deleteFrom() {
            const row = window.prompt('Delete from which message? The first message is 0.');
            if (!row?.trim()) return;
            const index = Number(row);
            if (!Number.isInteger(index) || index < 0 || index >= messages.length)
                throw new Error('Choose a message in this chat.');
            return index;
        },
        saveChat,
        async forceSave() {
            await host.saveSettings(host.settings);
            await saveChat();
        },
        async saveSettings(next) {
            const previous = JSON.stringify(connection.baseline.formatting);
            const formatting = replyFormatting(next);
            const changed = previous !== JSON.stringify(formatting);
            if (changed && previous !== JSON.stringify(connection.draft.formatting))
                throw new Error('Save or discard your reply formatting changes before running this command.');
            if (!(await connection.savePreferences(host.settings, next)))
                throw new Error('Could not save settings. Check your settings before retrying.');
            host.settings = connection.settings ?? next;
            if (changed && previous === JSON.stringify(connection.draft.formatting))
                connection.draft.formatting = formatting;
            Object.assign(solo, completionSettings(host.settings, connection.models));
            regex = undefined;
        },
        promptSettings() {
            // A prompt in this script sees globals written by earlier commands, before the final save.
            if (!run.writes?.global) return host.settings;
            const extensions = fields(host.settings.extension_settings);
            const variables = { ...fields(extensions.variables), global: run.globals };
            return { ...host.settings, extension_settings: { ...extensions, variables } };
        },
    };
    const generation = generationCommands(host, connection, chat);
    run.controller.beforeCommand = generation.beforeCommand;
    for (const command of [
        ...messageCommands(host),
        ...detailCommands(host),
        ...promptCommands(host, connection.library.reasoning),
        ...injectionCommands(host),
        ...generation.commands,
    ])
        registerCommand(run.parser.commands, command);
    return generation.finish;
}
