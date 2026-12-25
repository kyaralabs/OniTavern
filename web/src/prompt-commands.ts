import Fuse from 'fuse.js';
import { toast } from 'svelte-sonner';
import { isTrueBoolean } from '#shared/strings.ts';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { createPromptEntryCommands, createReplySettingCommands } from '#shared/slash-commands/prompt-entries.ts';
import type { CommandHost } from './command-host.ts';
import { fields, string, type Fields } from './fields.ts';
import { applyPreset } from './writing-presets.ts';
import { promptDraft, withPrompts } from './prompt-manager.ts';

export function promptCommands(host: CommandHost, templates: ReadonlyMap<string, Fields>): SlashCommand[] {
    const entries = createPromptEntryCommands(
        () => promptDraft(host.settings),
        (draft) => host.saveSettings(withPrompts(host.settings, draft)),
    );
    const reply = createReplySettingCommands(
        (key) => string(host.settings.power_user?.[key]),
        (key, value) =>
            host.saveSettings({ ...host.settings, power_user: { ...host.settings.power_user, [key]: value } }),
    );
    return [
        ...entries,
        ...reply,
        {
            name: 'reasoning-template',
            aliases: ['reasoning-formatting', 'reasoning-preset'],
            namedArgumentList: [{ name: 'quiet' }],
            async callback(args, value) {
                if (!value) return string(fields(host.solo.power.reasoning).name);
                const quiet = isTrueBoolean(String(args.quiet));
                const names = [...templates.keys()];
                const name =
                    names.find((name) => name.toLowerCase() === String(value).toLowerCase()) ??
                    new Fuse(names).search(String(value))[0]?.item;
                const template = name && templates.get(name);
                if (!name || !template) {
                    if (!quiet) toast.warning('Reasoning template not found.');
                    return '';
                }
                await host.saveSettings(applyPreset(host.settings, 'reasoning', name, template, false).settings);
                if (!quiet) toast.success('Reasoning template selected: ' + name);
                return name;
            },
        },
    ];
}
