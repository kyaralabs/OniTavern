import Fuse from 'fuse.js';
import { toast } from 'svelte-sonner';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.ts';
import { applyTheme, defaultTheme } from './appearance.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { string, type Fields } from './fields.ts';

export function appearanceCommands(host: CommandHost, connection: Connection): SlashCommand[] {
    async function update(changes: Fields) {
        await host.saveSettings({ ...host.settings, power_user: { ...host.settings.power_user, ...changes } });
        return '';
    }

    function layout(name: string, alias: string, chat_display: number): SlashCommand {
        return { name, aliases: [alias], namedArgumentList: [], callback: () => update({ chat_display }) };
    }

    return [
        layout('flat', 'default', 0),
        layout('bubble', 'bubbles', 1),
        layout('single', 'story', 2),
        {
            name: 'vn',
            namedArgumentList: [],
            callback: () => update({ waifuMode: !host.settings.power_user?.waifuMode }),
        },
        {
            name: 'theme',
            namedArgumentList: [],
            async callback(_, value) {
                if (!value) return String(host.settings.power_user?.theme ?? defaultTheme);
                const theme = new Fuse(connection.themes, { keys: ['name'] }).search(String(value))[0]?.item;
                if (theme) await host.saveSettings(applyTheme(host.settings, theme));
                else toast.warning('Could not find theme with name: ' + value);
                return '';
            },
        },
        {
            name: 'custom-css',
            namedArgumentList: [],
            async callback(_, value) {
                const state = String(value).trim().toLowerCase();
                const current = host.settings.power_user?.custom_css_enabled !== false;
                if (state !== 'toggle' && !isTrueBoolean(state) && !isFalseBoolean(state)) return String(current);
                const enabled = state === 'toggle' ? !current : isTrueBoolean(state);
                await update({ custom_css_enabled: enabled });
                return String(enabled);
            },
        },
        {
            name: 'css-var',
            namedArgumentList: [{ name: 'varname' }, { name: 'to' }],
            callback(args, value) {
                const to = string(args.to) || 'chat';
                const name = string(args.varname);
                const id = to === 'chat' ? 'chat' : to === 'background' ? 'bg1' : '';
                const target = id && document.getElementById(id);
                if (!target) toast.error('CSS target not available: ' + to);
                else if (!name.startsWith('--')) toast.error('CSS variable names must start with "--".');
                else target.style.setProperty(name, String(value));
                return '';
            },
        },
    ];
}
