import { toast } from 'svelte-sonner';
import { createRegexCommands } from '#shared/regex-commands.ts';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { regexPresets, selectRegexPreset, toggleRegex } from './regex-settings.ts';

export function regexCommands(host: CommandHost, connection: Connection): SlashCommand[] {
    return createRegexCommands({
        scripts: () => host.regex().getRegexScripts(),
        presets: () => regexPresets(host.settings),
        toggle: (script, disabled) => toggleRegex(connection, host, script, disabled),
        select: (id) => selectRegexPreset(connection, host, id),
        warning: (message) => toast.warning(message),
        success: (message) => toast.success(message),
    });
}
