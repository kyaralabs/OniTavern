import { tick } from 'svelte';
import { isFalseBoolean } from '#shared/strings.ts';
import { registerCommand, type SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { chatRegex, completionSettings, fields } from './solo.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import type { Connection } from './connection.svelte.ts';
import type { prepareCommands } from './commands.ts';
import { replyFormatting } from './reply-formatting.ts';
import { navigationCommands, characterChat } from './navigation-commands.ts';
import { appearanceCommands } from './appearance-commands.ts';
import { backgroundCommands } from './background-commands.ts';
import { quickExecution } from './quick-execution.ts';
import { quickReplyCommands } from './quick-reply-commands.ts';
import type { QuickEvent } from './quick-events.ts';
import { regexCommands } from './regex-commands.ts';
import { dialogCommands } from './dialog-commands.ts';
import { findCommandCharacter, peopleCommands } from './people-commands.ts';
import { connectionCommands } from './connection-commands.ts';
import type { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.ts';
import { loreCommands } from './lore-commands.ts';
import { messageCommands } from './message-commands.ts';
import { vectorCommands } from './vector-commands.ts';
import { dataBankCommands } from './data-bank-commands.ts';
import { detailCommands } from './detail-commands.ts';
import { promptCommands } from './prompt-commands.ts';
import { toolCommands, toolRunner } from './tool-commands.ts';
import { unavailableCommands } from './unavailable-commands.ts';
import { generationCommands } from './generation-commands.ts';
import { injectionCommands } from './script-injections.ts';
import type { CommandOutput } from '#shared/slash-commands/returns.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { ChoosePersona } from './personas.ts';
import type { ChatRows, Target } from './chat.ts';
import type { Character } from './characters.ts';
import type { MacroContext, Solo } from './solo.ts';

export type CommandShell = {
    opened: (chat: ChatSession) => Promise<void>;
    choosePersona: ChoosePersona;
    show: (target?: Target) => void;
    editCharacter: (card: Character) => void;
    refresh: () => void;
    showChats: () => void;
    closeDrawer: () => Promise<void>;
};

export type CommandView = {
    target: Target;
    shell: CommandShell;
    connection: Connection;
    output: CommandOutput;
    displayed: () => string | undefined;
    reasoningVisibility: (start: number, end: number, open?: boolean) => Promise<void>;
    reveal: (count: number, scroll: boolean, index?: number) => Promise<void>;
};

export type CommandHost = {
    choosePersona: ChoosePersona;
    stop: () => void;
    invoke: (closure: SlashCommandClosure) => Promise<void>;
    settingsChanged: () => void;
    flush: () => Promise<void>;
    switchChat: (target?: Target) => Promise<void>;
    openCharacter: (avatar: string) => Promise<void>;
    refreshGreeting: (previousName: string) => Promise<void>;
    editCharacter: CommandShell['editCharacter'];
    refresh: CommandShell['refresh'];
    solo: MacroContext;
    settings: Settings;
    messages: ChatRows;
    file: string;
    files: File[];
    output: CommandOutput;
    signal: AbortSignal;
    resolveVariable: (name: string) => unknown;
    changed: (lastOnly?: boolean) => void;
    saveSettings: (next: Settings) => Promise<void>;
    promptSettings: () => Settings;
    resume: () => void;
    ephemeral: Set<string>;
    generationEnded: () => void;
    automate: (event: QuickEvent) => Promise<void>;
    autoStack: boolean[];
    setInput: (text: string) => void;
    takeInput: () => string | undefined;
    confirm: (text: string) => Promise<boolean>;
    deleteFrom: () => Promise<number | undefined>;
    reasoningVisibility: (start: number, end: number, open?: boolean) => Promise<void>;
    saveChat: (afterSave?: () => Promise<void>) => Promise<void>;
    forceSave: () => Promise<void>;
    regex: () => Solo['regex'];
    findCharacter: (name: string) => Promise<Character | undefined>;
};

export function attachCommands(
    run: ReturnType<typeof prepareCommands>,
    solo: MacroContext,
    chat: ChatSession,
    connection: Connection,
    shell: CommandShell,
    actions: Pick<CommandHost, 'saveChat' | 'flush' | 'switchChat' | 'signal' | 'settings'> & {
        view: CommandView;
        autoStack: boolean[];
        current: () => ChatSession;
    },
) {
    const { messages, file } = chat;
    const { saveChat, flush, switchChat, signal, settings, view } = actions;
    let regex: Solo['regex'] | undefined;
    let greeting = messages[0];
    let scriptedInput: string | undefined;
    const host: CommandHost = {
        solo,
        settings,
        messages,
        file,
        signal,
        output: view.output,
        autoStack: actions.autoStack,
        automate: (event) => quick.automate(event),
        reasoningVisibility: view.reasoningVisibility,
        flush,
        switchChat,
        choosePersona: shell.choosePersona,
        stop() {
            const controller = actions.current().controller;
            if (controller?.signal === signal) controller.abort();
        },
        async invoke(closure) {
            // A loader or toast can outlive /go and the view that created it.
            const current = actions.current();
            if (!current.view || signal.aborted) return;
            if (current.controller?.signal === signal) {
                if (closure.abortController === run.controller) await closure.execute();
                else {
                    const copy = run.parse(closure.rawText);
                    copy.scope.parent = closure.scope.parent;
                    await copy.execute();
                }
            } else if (!current.pending) {
                current.runCommand(connection, shell, closure);
                await current.pending;
            }
        },
        refresh: shell.refresh,
        editCharacter: shell.editCharacter,
        async openCharacter(avatar) {
            await flush();
            await switchChat(await characterChat(avatar, host));
        },
        async refreshGreeting(previousName) {
            try {
                if ((await chat.refreshGreeting(previousName)) && run.writes) run.writes.local = true;
            } finally {
                host.resume();
            }
        },
        get files() {
            return chat.files;
        },
        set files(files) {
            chat.files = files;
        },
        resolveVariable: run.resolveVariable,
        resume: run.resume,
        regex: () => (regex ??= chatRegex(solo, host.settings)),
        findCharacter: (name) => findCommandCharacter(host, name),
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
        setInput(text) {
            scriptedInput = text;
            chat.draft = text;
        },
        takeInput() {
            const text = scriptedInput;
            scriptedInput = undefined;
            return chat.draft === text ? text : undefined;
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
            host.settingsChanged();
        },
        settingsChanged() {
            Object.assign(solo, completionSettings(host.settings, connection.models), {
                userAvatar: String(host.settings.user_avatar ?? ''),
            });
            regex = undefined;
            run.refresh();
        },
        promptSettings() {
            // A prompt in this script sees globals written by earlier commands, before the final save.
            if (!run.writes?.global) return host.settings;
            const extensions = fields(host.settings.extension_settings);
            const variables = { ...fields(extensions.variables), global: run.globals };
            return { ...host.settings, extension_settings: { ...extensions, variables } };
        },
    };
    const generation = generationCommands(host, connection, chat, toolRunner(run));
    const backgrounds = backgroundCommands(host, connection, generation.quietPrompt);
    const quick = quickExecution(host, connection, chat, run, generation);
    run.controller.beforeCommand = generation.beforeCommand;
    function extensionCommands(extension: string, commands: SlashCommand[]) {
        if (solo.disabledExtensions.includes(extension) || !connection.extensionsEnabled) {
            for (const command of commands) disable(command, extension);
        }
        return commands;
    }
    function disable(command: SlashCommand, extension: string) {
        command.callback = () => {
            throw new Error('Enable ' + extension + ' to use /' + command.name + '.');
        };
    }
    const commands: SlashCommand[] = [
        {
            name: 'pm-render',
            namedArgumentList: [{ name: 'refresh' }],
            callback(args) {
                // Prompt inspection becomes available again once the script releases the writer.
                void chat.pending?.then(async () => {
                    await tick();
                    if (chat.view) await connection.renderPrompts?.(!isFalseBoolean(String(args.refresh)));
                });
                return '';
            },
        },
        ...toolCommands(host, run),
        ...unavailableCommands(),
        ...navigationCommands(host, chat, shell, view),
        ...appearanceCommands(host, connection),
        ...backgrounds.commands,
        ...dialogCommands(host, generation.stop),
        ...regexCommands(host, connection),
        ...extensionCommands('vectors', vectorCommands(host)),
        ...extensionCommands('attachments', dataBankCommands(host, connection)),
        ...extensionCommands('quick-reply', quickReplyCommands(host, connection, chat, run, quick.execute)),
        ...peopleCommands(host),
        ...connectionCommands(host, connection),
        ...loreCommands(host, connection),
        ...messageCommands(host),
        ...detailCommands(host),
        ...promptCommands(host, connection.library.reasoning),
        ...injectionCommands(host),
        ...generation.commands,
    ];
    for (const command of commands) {
        const extension = command.name.startsWith('regex')
            ? 'regex'
            : command.name.startsWith('profile')
              ? 'connection-manager'
              : command.name === 'count'
                ? 'token-counter'
                : undefined;
        if (extension && solo.disabledExtensions.includes(extension)) disable(command, extension);
        registerCommand(run.parser.commands, command);
    }
    return {
        finish: generation.finish,
        start: quick.start,
        summarize: generation.summarize,
        chooseBackground: backgrounds.automatic,
    };
}
