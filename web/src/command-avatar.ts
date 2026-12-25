import { mount, unmount } from 'svelte';
import { toast } from 'svelte-sonner';
import type { NamedArguments } from '#shared/slash-commands/SlashCommand.js';
import { isFalseBoolean } from '#shared/strings.js';
import { fetchAttachment } from './api.ts';
import type { CommandHost } from './command-host.ts';
import { string } from './fields.ts';

// Card and persona commands both accept an image, a local path or a request to choose a file.
export async function commandAvatar(host: CommandHost, args: NamedArguments) {
    const source = string(args.avatar).trim();
    if (!source) return;
    const { signal } = host;
    let image: Blob | undefined;
    if (source.toLowerCase() !== 'prompt') {
        try {
            const path = !source.includes('/') && source.endsWith('.png') ? '/characters/' + source : source;
            image = await (await fetchAttachment(path, signal)).blob();
            if (!image.type.startsWith('image/')) throw new Error();
        } catch {
            signal.throwIfAborted();
            toast.warning('Choose a local image for the avatar.');
            return;
        }
    }
    const crop = !isFalseBoolean(string(args.avatarPromptResize)) && !host.solo.power.never_resize_avatars;
    if (image && !crop) return image;
    const { default: Avatar } = await import('./CommandAvatar.svelte');
    signal.throwIfAborted();
    const result = await new Promise<Blob | undefined>((resolve) => {
        const cancel = () => finish();
        function finish(value?: Blob) {
            signal.removeEventListener('abort', cancel);
            void unmount(dialog);
            resolve(value);
        }
        const dialog = mount(Avatar, { target: document.body, props: { image, crop, finish } });
        signal.addEventListener('abort', cancel, { once: true });
    });
    signal.throwIfAborted();
    return result;
}
