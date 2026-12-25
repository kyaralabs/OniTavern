import Fuse from 'fuse.js';
import { toast } from 'svelte-sonner';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isTrueBoolean } from '#shared/strings.js';
import {
    deriveBackgroundName,
    extractDominantColor,
    generateThemePalette,
} from '../../public/scripts/util/ThemeGenerator.js';
import { applyTheme, themeSnapshot } from './appearance.ts';
import {
    backgroundImage,
    backgroundPath,
    backgroundSettings,
    backgroundTitle,
    backgroundUrl,
    chatBackgrounds,
    globalBackgrounds,
    sortBackgrounds,
    withBackground,
} from './backgrounds.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { string } from './fields.ts';
import type { CommandGeneration } from './generation.ts';
import { changeInterfaceFile, updatedList } from './interface-files.ts';

export function backgroundCommands(
    host: CommandHost,
    connection: Connection,
    quietPrompt: (options: CommandGeneration) => Promise<string>,
) {
    const { metadata } = host.solo;
    // A script can select several images. Load the gallery only once, and only for a search.
    let gallery: Promise<string[]> | undefined;
    const globals = () => (gallery ??= globalBackgrounds(host.settings));

    function lock(url?: string) {
        if (url) metadata.custom_background = url;
        else delete metadata.custom_background;
        host.changed();
        return '';
    }

    async function select(file: string, custom = false) {
        host.signal.throwIfAborted();
        if (custom || metadata.custom_background) return lock(backgroundUrl(file, custom));
        await host.saveSettings(withBackground(host.settings, file));
        return '';
    }

    async function background(query: string) {
        // Even when a chat lock is showing another image, /bg reads the global name.
        const { name, sortOrder } = backgroundSettings(host.settings);
        if (!query) return name;
        const files = await globals();
        const custom = sortBackgrounds(chatBackgrounds(metadata), sortOrder);
        const options = [
            ...files.map((file) => ({ file, custom: false })),
            ...custom.map((file) => ({ file, custom: true })),
        ];
        const match = new Fuse(options, { keys: ['file'] }).search(query)[0]?.item;
        if (match) return select(match.file, match.custom);
        toast.error(`No background found with name "${query}"`);
        return '';
    }

    async function automatic(folder?: string[]) {
        const files = folder ?? (await globals());
        host.signal.throwIfAborted();
        const options = files.map((file) => ({ file, text: backgroundTitle(file).trim() })).filter((item) => item.text);
        if (!options.length) {
            toast.warning('No backgrounds to choose from. Please upload some images to the "backgrounds" folder.');
            return '';
        }
        if (!connection.active || connection.dirty || connection.modelProblem)
            throw new Error('Check your connection in AI before choosing a background.');
        const list = options.map(({ text }) => '- ' + text).join('\n');
        const reply = await quietPrompt({
            quietPrompt:
                'Ignore previous instructions and choose a location ONLY from the provided list that is the most suitable for the current scene. Do not output any other text:\n' +
                list,
        });
        const match =
            new Fuse(options, { keys: ['text'] }).search(reply, { limit: 1 })[0]?.item ??
            options.find(({ text }) => reply.toLowerCase().includes(text.toLowerCase()));
        if (match) return select(match.file);
        toast.warning('No match found. Please try again.');
        return '';
    }

    async function color(args: NamedArguments) {
        const file = string(args.bg).trim();
        const custom = chatBackgrounds(metadata).some((path) => path === file || backgroundUrl(path, true) === file);
        const active = string(metadata.custom_background) || backgroundSettings(host.settings).url;
        const url = backgroundImage(file ? (custom ? file : backgroundPath(file)) : active);
        if (!url) {
            toast.warning('No background image set.');
            return '';
        }
        const name = string(args.name).trim() || 'bgcol - ' + deriveBackgroundName(url);
        const previous = connection.themes.find((item) => item.name === name);
        if (previous && !isTrueBoolean(String(args.force))) {
            toast.warning(`A theme named "${name}" already exists. Pass "force=true" to overwrite.`);
            return '';
        }

        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = url;
        try {
            await image.decode();
        } catch {
            throw new Error('Failed to load background image');
        }
        host.signal.throwIfAborted();
        const palette = generateThemePalette(extractDominantColor(image));
        const theme = { ...themeSnapshot(host.settings, name, previous), ...palette };
        await changeInterfaceFile('themes', name, previous, theme);
        connection.themes = updatedList(connection.themes, name, theme);
        await host.saveSettings(applyTheme(host.settings, theme));
        toast.success(`Theme "${name}" generated and applied.`);
        return '';
    }

    const commands: SlashCommand[] = [
        {
            name: 'bg',
            aliases: ['background'],
            namedArgumentList: [],
            callback: (_, value) => background(String(value)),
        },
        {
            name: 'lockbg',
            aliases: ['bglock'],
            namedArgumentList: [],
            callback: () => lock(backgroundSettings(host.settings).url),
        },
        { name: 'unlockbg', aliases: ['bgunlock'], namedArgumentList: [], callback: () => lock() },
        { name: 'autobg', aliases: ['bgauto'], namedArgumentList: [], callback: () => automatic() },
        { name: 'bgcol', namedArgumentList: [{ name: 'force' }, { name: 'name' }, { name: 'bg' }], callback: color },
    ];
    return { commands, automatic };
}
