import { toast } from 'svelte-sonner';
import { readProfileStream } from '#shared/chat-completion-request.ts';
import { getProfileValues, profileRequest } from '#shared/profile-request.ts';
import type { NamedArguments } from '#shared/slash-commands/SlashCommand.ts';
import { SlashCommandClosure } from '#shared/slash-commands/SlashCommandClosure.ts';
import { formatReasoningBlock } from '#shared/slash-commands/details.ts';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.ts';
import { sendCompletion } from './api.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import { sourceFor, type Profile } from './connection-profiles.ts';
import { fields, string } from './fields.ts';
import { presets } from './providers.ts';
import { readCompletion } from './reasoning.ts';
import { chatNames, generationInputs } from './solo-prompt.ts';

export async function profileStream(
    host: CommandHost,
    connection: Connection,
    item: Profile | undefined,
    args: NamedArguments,
    value: string,
) {
    if (!value) return '';
    const profile = item && getProfileValues(item);
    const source = profile && sourceFor(string(profile.api));
    if (!profile || !source) {
        toast.warning('Choose a connection profile with a supported provider.');
        return '';
    }

    // Stop on this notice ends just the stream. The composer can still stop the entire script.
    const stop = new AbortController();
    const signal = AbortSignal.any([host.signal, stop.signal]);
    const action = isFalseBoolean(String(args.stop))
        ? undefined
        : {
              label: 'Stop',
              onClick: (event: MouseEvent) => {
                  event.preventDefault();
                  stop.abort();
              },
          };
    const title = string(args.generating) || 'Generating…';
    const id = toast(title, { duration: Infinity, action, dismissible: false });
    const system = string(args.system);
    const messages = [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: value }];
    const { solo } = host;
    let text = '';
    let reasoning = '';
    const request = async (stream: boolean) => {
        const payload = await profileRequest(generationInputs(solo, chatNames(solo), host.file), solo.settings, {
            profile,
            source,
            proxies: presets(host.settings),
            preset: connection.library.openai.get(string(profile.preset)),
            messages,
            maxTokens: Number(args.length) || 2048,
            stream,
        });
        const response = await sendCompletion(payload, signal);
        if (!response.ok) throw new Error('Profile generation failed.');
        if (!stream) {
            const data = fields(await response.json());
            if (data.error) throw new Error('Profile generation failed.');
            ({ text, reasoning } = readCompletion(data, {
                ...solo.settings,
                chat_completion_source: source,
                show_thoughts: true,
            }));
            return;
        }
        const read = readProfileStream(response, {
            getSource: () => source,
            checkError(raw) {
                const data = fields(JSON.parse(raw));
                if (data.error || data.detail || typeof data.message === 'string') throw new Error('Streaming failed.');
            },
            isDataURL: (url) => url.startsWith('data:'),
        });
        for await (const chunk of read()) {
            text = chunk.text;
            reasoning = chunk.state.reasoning;
            toast(title, {
                id,
                duration: Infinity,
                action,
                dismissible: false,
                description: [reasoning, text].filter(Boolean).join('\n').slice(-400),
            });
        }
    };

    try {
        try {
            await request(true);
        } catch {
            if (!signal.aborted) await request(false);
        }
    } catch {
        if (!signal.aborted) {
            toast.dismiss(id);
            toast.error('The profile could not generate a reply.');
            return '';
        }
    }
    if (host.signal.aborted) {
        toast.dismiss(id);
        return '';
    }

    const delay = string(args.delay).toLowerCase() === 'infinite' ? Infinity : Number(args.delay);
    const completed = stop.signal.aborted ? title + ' [Stopped]' : string(args.completed) || 'Generated';
    toast(completed, {
        id,
        action: undefined,
        closeButton: true,
        dismissible: true,
        description: [reasoning, text].filter(Boolean).join('\n'),
        descriptionClass: 'max-h-60 overflow-y-auto whitespace-pre-wrap',
        duration: delay < 0 ? Infinity : Number.isNaN(delay) ? 3000 : delay,
    });
    const callback = stop.signal.aborted ? args.onStop : args.onComplete;
    if (callback instanceof SlashCommandClosure) {
        const copy = callback.getCopy();
        copy.onProgress = () => {};
        try {
            await host.invoke(copy);
        } catch {
            toast.error('The profile callback failed.');
        }
    }
    if (!text && !stop.signal.aborted) return '';
    return isTrueBoolean(String(args.reasoning)) && reasoning
        ? formatReasoningBlock(reasoning, text, connection.baseline.formatting.reasoning).formatted
        : text;
}
