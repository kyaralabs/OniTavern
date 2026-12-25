import { toast } from 'svelte-sonner';
import type { SlashCommand } from '#shared/slash-commands/SlashCommand.ts';

const message = 'not available in this version';

function command(name: string, aliases: string[] = [], args = ''): SlashCommand {
    return {
        name,
        aliases,
        namedArgumentList: args ? args.split(' ').map((name) => ({ name })) : [],
        callback() {
            toast.info('/' + name, { id: 'unavailable-command', description: message });
            return message;
        },
    };
}

export function unavailableCommands(): SlashCommand[] {
    return [
        command(
            'imagine',
            ['sd', 'img', 'image'],
            'quiet gallery negative extend edit multimodal snap processing seed width height steps cfg skip model sampler scheduler vae upscaler hires scale denoise 2ndpass faces',
        ),
        command('imagine-source', ['sd-source', 'img-source']),
        command('imagine-style', ['sd-style', 'img-style']),
        command('imagine-comfy-workflow', ['icw']),
        command('caption', [], 'quiet mesId index'),
        command('speak', ['narrate', 'tts'], 'voice'),
        command('expression-set', ['sprite', 'emote'], 'type'),
        command('expression-fallback'),
        command('expression-folder-override', ['spriteoverride', 'costume'], 'name'),
        command('expression-last', ['lastsprite']),
        command('expression-list', ['expressions'], 'return filter custom'),
        command('expression-classify', ['classify'], 'api filter prompt'),
        command('expression-upload', ['uploadsprite'], 'name label folder spriteName'),
        command('show-gallery', ['sg']),
        command('list-gallery', ['lg'], 'char group'),
    ];
}
