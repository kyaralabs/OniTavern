import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import type { NamedArgumentsCapture } from '#shared/slash-commands/SlashCommand.ts';
import type { CommandHost } from './command-host.ts';

export type Choice = { text: string; icon: string; tooltip: string };
type Prompt = {
    kind: 'input' | 'popup' | 'buttons' | 'pick-icon';
    args: NamedArgumentsCapture;
    text: string;
    buttons?: Choice[];
    multiple?: boolean;
    submitOnEnter?: boolean;
    icons?: string[][];
};
type Request = Prompt & {
    selected: SvelteSet<number>;
    close: (answer?: string) => void;
};

export const dialogs = new SvelteSet<Request>();

export function ask(signal: AbortSignal, prompt: Prompt) {
    signal.throwIfAborted();
    return new Promise<string | undefined>((resolve) => {
        const request: Request = {
            ...prompt,
            selected: new SvelteSet(),
            close(answer) {
                signal.removeEventListener('abort', cancel);
                dialogs.delete(request);
                resolve(answer);
            },
        };
        const cancel = () => request.close();
        signal.addEventListener('abort', cancel, { once: true });
        dialogs.add(request);
    });
}

type Loader = {
    id: string;
    slug: string;
    blocking: boolean;
    mode: 'none' | 'static' | 'stoppable';
    message: string;
    title: string;
    stopTooltip: string;
    finish: (
        action: 'stop' | 'hide',
        invoke?: CommandHost['invoke'],
        stop?: () => void | Promise<string>,
    ) => Promise<void>;
};

export const loaders = new SvelteMap<string, Loader>();
export const waitingForToast = new SvelteSet<string | number>();
