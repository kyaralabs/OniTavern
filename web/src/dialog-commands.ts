import DOMPurify from 'dompurify';
import { toast } from 'svelte-sonner';
import { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.ts';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.ts';
import { escapeHtml, isTrueBoolean, isFalseBoolean } from '#shared/strings.ts';
import type { CommandHost } from './command-host.ts';
import { ask, loaders, waitingForToast, type Choice } from './command-dialogs.ts';
import { isMobile, shouldSendOnEnter } from './built-ins.ts';
import { copyText } from './clipboard.ts';
import CommandEcho from './CommandEcho.svelte';
import { fields, string } from './fields.ts';

let loaderId = 0;
let messageSound: HTMLAudioElement | undefined;
let icons: Promise<string[][]> | undefined;

// Script buttons and saved replies store Font Awesome class names, including aliases.
// Load the shipped styles only if a script asks for them.
export function commandIcons() {
    function stylesheet(name: string) {
        return new Promise<HTMLLinkElement>((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'stylesheet';
            link.href = '/css/' + name + '.min.css';
            link.onload = () => resolve(link);
            link.onerror = () => reject(new Error('Could not load icons.'));
            document.head.append(link);
        });
    }
    return (icons ??= Promise.all([stylesheet('fontawesome'), stylesheet('solid')]).then(([css]) =>
        Array.from(css.sheet?.cssRules ?? [])
            .filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && !!rule.style.content)
            .map((rule) => rule.selectorText.split(/,\s*/).map((selector) => selector.split('::')[0].slice(1))),
    ));
}

function sanitize(value: string) {
    return DOMPurify.sanitize(value, { FORBID_TAGS: ['style'] });
}

function choices(json: unknown): Choice[] {
    try {
        const labels: unknown = JSON.parse(String(json));
        if (!Array.isArray(labels)) return [];
        const buttons = labels.map((label) => {
            const { text, tooltip, icon } = fields(label);
            return { text: string(label) || string(text), tooltip: string(tooltip), icon: string(icon) };
        });
        return buttons.every((button) => button.text) ? buttons : [];
    } catch {
        return [];
    }
}

async function echo(host: CommandHost, args: NamedArguments, text: string) {
    if (!text) return '';
    const html = args.escapeHtml !== undefined && !isTrueBoolean(string(args.escapeHtml));
    const value = html ? sanitize(text) : text;
    const level = args.severity;
    const severity = level === 'warning' || level === 'error' || level === 'success' ? level : 'info';
    if (level && level !== severity) toast.warning('Unknown severity for /echo. Using info.');
    const wait = isTrueBoolean(string(args.awaitDismissal));
    const timeout = parseInt(string(args.timeout));
    const extended = parseInt(string(args.extendedTimeout ?? '10000'));
    const color = string(args.color);
    const callback = args.onClick;
    if (callback && !(callback instanceof SlashCommandClosure)) toast.warning('onClick must be a closure.');
    let clicked = false;
    const componentProps = {
        value: html ? value : escapeHtml(value),
        title: html ? sanitize(string(args.title)) : escapeHtml(string(args.title)),
        extend() {
            if (clicked || (timeout === 0 && !extended)) return;
            if (toast.getActiveToasts().some((t) => t.id === id))
                toast[severity](CommandEcho, { id, duration: Math.max(extended, 1) });
        },
        async click() {
            if (clicked) return;
            clicked = true;
            try {
                if (callback instanceof SlashCommandClosure) await host.invoke(callback);
            } catch (error) {
                toast.error(error instanceof Error ? error.message : 'Toast command failed.');
            } finally {
                toast.dismiss(id);
            }
        },
    };
    if (
        isTrueBoolean(string(args.preventDuplicates)) &&
        toast.getActiveToasts().some((t) => t.title === CommandEcho && t.componentProps?.value === componentProps.value)
    )
        return value;
    let done: () => void;
    const dismissed = new Promise<void>((resolve) => {
        done = resolve;
    });
    const id = toast[severity](CommandEcho, {
        componentProps,
        class: string(args.cssClass),
        style: CSS.supports('color', color) ? 'background-color:' + color : undefined,
        duration: timeout === 0 ? Infinity : timeout || 4000,
        closeButton: true,
        onDismiss: () => done(),
        onAutoClose: () => done(),
    });
    if (wait) {
        const stop = () => toast.dismiss(id);
        waitingForToast.add(id);
        host.signal.addEventListener('abort', stop, { once: true });
        await dismissed;
        host.signal.removeEventListener('abort', stop);
        waitingForToast.delete(id);
    }
    return value;
}

function loader(host: CommandHost, args: NamedArguments, wrapped = false) {
    const onHide = wrapped ? undefined : args.onHide;
    const onStop = args.onStop;
    if (onHide && !(onHide instanceof SlashCommandClosure)) throw new Error('onHide must be a closure.');
    if (onStop && !(onStop instanceof SlashCommandClosure)) throw new Error('onStop must be a closure.');
    const id = 'loader_' + ++loaderId;
    const clear = () => {
        host.signal.removeEventListener('abort', clear);
        args._abortController?.removeEventListener('abort', clear);
        return loaders.delete(id);
    };
    async function finish(
        action: 'stop' | 'hide',
        invoke = host.invoke,
        stop: () => void | Promise<string> = host.stop,
    ) {
        if (!clear()) return;
        const handler = action === 'hide' ? onHide : onStop;
        if (handler instanceof SlashCommandClosure) {
            try {
                await invoke(handler.getCopy());
            } catch (error) {
                toast.error(error instanceof Error ? error.message : 'Loader command failed.');
            }
        } else if (action === 'stop') await stop();
    }
    loaders.set(id, {
        id,
        message: string(args.message ?? 'Generating...'),
        title: string(args.title),
        stopTooltip: string(args.stopTooltip ?? 'Stop'),
        slug: string(args.slug ?? (wrapped ? 'slash-wrap' : 'slash-show')),
        mode: args.toast === 'none' || args.toast === 'static' ? args.toast : 'stoppable',
        blocking: !isFalseBoolean(string(args.blocking)),
        finish,
    });
    host.signal.addEventListener('abort', clear, { once: true });
    args._abortController?.addEventListener('abort', clear, { once: true });
    return { id, clear };
}

async function hide(host: CommandHost, args: NamedArguments, stop?: () => Promise<string>) {
    const handle = string(args.handle);
    if (!handle && stop) {
        toast.warning('Choose a loader to stop.');
        return 'false';
    }
    const matches = [...loaders.values()].filter((item) => !handle || item.id === handle);
    for (const item of matches) await item.finish(stop ? 'stop' : 'hide', host.invoke, stop);
    return String(matches.length > 0);
}

function help(topic: string): [string, string] {
    switch (topic.toLowerCase().trim()) {
        case '1':
        case 'slash':
        case 'commands':
        case 'slashes':
        case 'slash commands':
            return [
                'slash_commands',
                'Start with / to run a command. Use | to pass its result to the next command. Try /pass Hello | /echo.',
            ];
        case '2':
        case 'format':
        case 'formatting':
        case 'formats':
        case 'chat formatting':
            return ['formatting', 'Write *italic*, **bold**, or `code`. Start a line with > to quote it.'];
        case '3':
        case 'hotkey':
        case 'hotkeys':
            return [
                'hotkeys',
                'Use Shift+Enter for a new line or Escape to stop a reply. See Settings → Chat → Keyboard shortcuts.',
            ];
        case '4':
        case 'macros':
        case 'macro':
            return [
                'macros',
                'Use {{user}} for your name, {{char}} for the character and {{lastMessage}} for the last message.',
            ];
        default:
            return ['help', 'Try /help slash, /help format, /help hotkeys or /help macros.'];
    }
}

export function dialogCommands(host: CommandHost, stopGeneration: () => Promise<string>): SlashCommand[] {
    const { signal } = host;
    return [
        {
            name: 'input',
            aliases: ['prompt'],
            namedArgumentList: [],
            async callback(args, value) {
                const submitOnEnter = shouldSendOnEnter(host.solo.power.send_on_enter);
                const answer = await ask(signal, { kind: 'input', args, text: sanitize(String(value)), submitOnEnter });
                signal.throwIfAborted();
                const name = answer === undefined ? 'onCancel' : 'onSuccess';
                const handler = args[name];
                if (handler instanceof SlashCommandClosure) await handler.execute();
                else if (handler) throw new Error(name + ' must be a closure.');
                return answer ?? '';
            },
        },
        {
            name: 'popup',
            namedArgumentList: [],
            async callback(args, value) {
                args.header = sanitize(string(args.header));
                const answer = await ask(signal, { kind: 'popup', args, text: sanitize(String(value)) });
                return isTrueBoolean(string(args.result)) ? (answer ?? '') : String(value);
            },
        },
        {
            name: 'buttons',
            namedArgumentList: [],
            async callback(args, value) {
                const buttons = choices(host.resolveVariable(string(args.labels)));
                if (!buttons.length) return '';
                if (buttons.some((button) => button.icon)) await commandIcons();
                const multiple = isTrueBoolean(string(args.multiple));
                const answer = await ask(signal, {
                    kind: 'buttons',
                    args: {},
                    text: sanitize(String(value)),
                    buttons,
                    multiple,
                });
                return answer ?? (multiple ? '[]' : '');
            },
        },
        {
            name: 'pick-icon',
            namedArgumentList: [],
            async callback() {
                return (
                    (await ask(signal, { kind: 'pick-icon', args: {}, text: '', icons: await commandIcons() })) ??
                    'false'
                );
            },
        },
        {
            name: 'loader-wrap',
            namedArgumentList: [],
            async callback(args, value) {
                if (!(value instanceof SlashCommandClosure)) throw new Error('A loader wraps a closure.');
                const handle = loader(host, args, true);
                try {
                    return (await value.getCopy().execute()).pipe ?? '';
                } finally {
                    handle.clear();
                }
            },
        },
        { name: 'loader-show', namedArgumentList: [], callback: (args) => loader(host, args).id },
        { name: 'loader-hide', namedArgumentList: [], callback: (args) => hide(host, args) },
        { name: 'loader-stop', namedArgumentList: [], callback: (args) => hide(host, args, stopGeneration) },
        {
            name: 'echo',
            rawQuotes: true,
            namedArgumentList: [],
            callback: (args, value) => echo(host, args, String(value)),
        },
        { name: 'is-mobile', namedArgumentList: [], callback: () => String(isMobile()) },
        {
            name: '?',
            aliases: ['help'],
            namedArgumentList: [],
            async callback(_, value) {
                const [type, message] = help(String(value));
                await host.output('chat', message, false);
                fields(host.messages.at(-1)?.extra).type = type;
                return '';
            },
        },
        {
            name: 'beep',
            aliases: ['ding'],
            namedArgumentList: [],
            callback() {
                const sound = (messageSound ??= new Audio('/sounds/message.mp3'));
                sound.volume = 0.8;
                sound.currentTime = 0;
                void sound.play().catch(() => toast.warning('Could not play the message sound.'));
                return '';
            },
        },
        {
            name: 'clipboard-get',
            namedArgumentList: [],
            async callback() {
                try {
                    return await navigator.clipboard.readText();
                } catch {
                    toast.warning('Could not read the clipboard. Check your browser permissions.');
                    return '';
                }
            },
        },
        {
            name: 'clipboard-set',
            namedArgumentList: [],
            async callback(_, value) {
                await copyText(String(value));
                return '';
            },
        },
    ];
}
