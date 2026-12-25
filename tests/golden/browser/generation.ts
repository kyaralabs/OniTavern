import { extension_prompt_roles, extension_prompt_types } from '#shared/prompt-constants.js';
import { substituteParams } from '#shared/macros/macro-system.js';
import { activateWorldInfo } from '#shared/world-info-activation.js';
import { quietGeneration } from '../../../web/src/generation.ts';
import { prepareTurn } from '../../../web/src/solo-prompt.ts';
import { uploadAttachments } from '../../../web/src/upload.ts';
import { injections } from '../../../web/src/injections.ts';
import { beginMacros } from '../../../web/src/chat-macros.ts';
import { loadLore } from '../../../web/src/lore.ts';
import { context } from './context.ts';
import { fields } from '../../../web/src/solo.ts';
import { observe } from './hooks.ts';

export async function hooks() {
    const { solo, saved, chat, file, worldNames } = await context();
    const signal = new AbortController().signal;
    solo.power.persona_description_position = 3;
    const options = { quietPrompt: 'When is the next ferry?', length: 37 };
    // Keep the historical event names for the corresponding boundaries in Svelte.
    const events: unknown[] = [{ event: 'generation_started', type: 'quiet', quietPrompt: options.quietPrompt }];
    observe(({ type, quietPrompt }, inputs) => {
        events.push({ event: 'GENERATION_AFTER_COMMANDS', type, quietPrompt });
        inputs.generationInterceptors = () => [
            {
                name: 'SD_ProcessTriggers',
                async run(rows) {
                    await Promise.resolve();
                    events.push('SD_ProcessTriggers');
                    rows[rows.length - 1].mes += ' [intercepted]';
                },
            },
            {
                name: 'vectors_rearrangeChat',
                run(rows) {
                    events.push({ vectors_rearrangeChat: rows.at(-1)?.mes });
                },
            },
        ];
        const note = () => inputs.extensionPrompts['2_floating_prompt'].value;
        const scan = inputs.getWorldInfoPrompt;
        inputs.getWorldInfoPrompt = async (...args) => {
            events.push({ event: 'worldinfo_entries_loaded', note: note() });
            const result = await scan(...args);
            events.push({ event: 'world_info_activated', note: note() });
            return result;
        };
        for (const include of [false, true])
            inputs.extensionPrompts['filter-' + include] = {
                value: 'Include: ' + include,
                position: extension_prompt_types.IN_CHAT,
                depth: 0,
                role: extension_prompt_roles.SYSTEM,
                scan: false,
                filter: async () => {
                    await Promise.resolve();
                    events.push({ filter: include });
                    return include;
                },
            };
        const completion = inputs.getCompletionInputs();
        inputs.getCompletionInputs = () => completion;
        completion.onPromptReady = async ({ chat }) => {
            events.push({
                event: 'chat_completion_prompt_ready',
                note: note(),
                context: solo.metadata.lastInContextMessageId ?? null,
            });
            await Promise.resolve();
            solo.metadata.lastInContextMessageId = 3;
            chat.push({ role: 'system', content: 'Prompt ready.' });
        };
        inputs.onAfterData = async ({ prompt }) => {
            events.push({
                event: 'generate_after_data',
                context: solo.metadata.lastInContextMessageId,
                last: prompt?.at(-1)?.content,
            });
            await Promise.resolve();
            prompt?.push({ role: 'system', content: 'After data.' });
            // Re-read the same extension prompts as a prompt inspection would.
            await inputs.getExtensionPrompt(extension_prompt_types.IN_CHAT);
        };
    });
    await quietGeneration(solo, saved, chat, file, worldNames, signal, options);
    events.push({ original: chat.at(-1)?.mes });
    return events;
}

export async function preview() {
    const { solo, saved, chat, file, worldNames } = await context();
    const signal = new AbortController().signal;
    const input = {
        solo,
        lore: await loadLore(solo, saved, worldNames, signal),
        chat,
        file,
        text: '',
        type: 'quiet' as const,
        draft: '',
        uploads: await uploadAttachments([], solo.name2, signal),
        signal,
    };
    const events: unknown[] = [];
    for (const immediately of [false, true]) {
        observe((_, inputs) => {
            inputs.generationInterceptors = () => [
                {
                    name: 'SD',
                    run(_, __, abort) {
                        events.push({ immediately });
                        abort(immediately);
                    },
                },
                {
                    name: 'vectors',
                    run() {
                        events.push('next interceptor');
                    },
                },
            ];
        });
        const { generated } = await prepareTurn(input);
        events.push({ generating: !!generated });
    }
    const last = chat[chat.length - 1];
    last.extra = {
        ...fields(last.extra),
        title: 'A lantern',
        append_title: true,
        media: [
            { type: 'audio', url: 'wick.wav', title: 'The wick', append_title: true },
            { type: 'audio', url: 'omit.wav', title: 'Not included' },
        ],
    };
    solo.metadata.lastInContextMessageId = 7;
    const marker = 'Preview the lighthouse.';
    observe((_, inputs) => {
        inputs.generationInterceptors = () => [
            {
                name: 'interceptor',
                run() {
                    events.push('unexpected interceptor');
                },
            },
        ];
        const completion = inputs.getCompletionInputs();
        inputs.getCompletionInputs = () => completion;
        completion.onPromptReady = async ({ chat, dryRun }) => {
            if (chat.some((item) => item.content === marker)) events.push({ ready: dryRun });
        };
        inputs.onAfterData = async ({ prompt }, dryRun) => {
            if (prompt?.some((item) => item.content === marker)) events.push({ after: dryRun, prompt });
        };
    });
    await prepareTurn(
        {
            ...input,
            solo: { ...solo, metadata: structuredClone(solo.metadata) },
            options: { quietPrompt: marker, skipWIAN: true },
        },
        () => {},
    );
    events.push({ context: solo.metadata.lastInContextMessageId });
    return events;
}

export async function worldInfoScans() {
    const { solo, saved, chat, file, worldNames } = await context();
    const lore = await loadLore(solo, saved, worldNames, new AbortController().signal);
    const prompts = injections(solo, chat);
    const { counter } = beginMacros(solo, chat, file, 'script');
    const original = solo.metadata;
    let metadata = original;
    const passes: unknown[] = [];
    const scan = async (length: number, text: string, dry = false) => {
        const { worldInfoString } = await activateWorldInfo({
            chat: [text, ...Array(length - 1).fill('')],
            maxContext: 1000,
            isDryRun: dry,
            settings: lore.settings,
            forced: lore.forced,
            getSortedEntries: async () => {
                // Replace the active chat metadata while the last scan is loading its books.
                if (length === 6) metadata = {};
                return lore.entries;
            },
            getMetadata: () => metadata,
            getScanContext: () => ({
                character: lore.character,
                tags: lore.tags,
                persona: solo.userAvatar,
                systemRole: extension_prompt_roles.SYSTEM,
                extensionPrompts: prompts.extensionPrompts,
                updateAuthorsNote: prompts.updateAuthorsNote,
            }),
            getExtensionPromptByName: prompts.getExtensionPromptByName,
            substituteParams,
            getTokenCount: counter.getTokenCount,
            applyRegex: (text) => text,
            onOverflow: () => {},
            onScanDone({ state, activated, budget }) {
                passes.push({
                    state: state.current,
                    entries: [...activated.entries.keys()],
                    overflow: budget.overflowed,
                });
            },
            onActivated: () => {},
        });
        return worldInfoString;
    };
    const delayed = await scan(1, 'springtide');
    const recursive = await scan(2, 'springtide');
    const firstPasses = passes.splice(0);
    const dry = await scan(3, '', true);
    const afterDryRun = structuredClone(metadata.timedWorldInfo);
    const sticky = await scan(3, '');
    const cooldown = await scan(4, 'springtide');
    const retry = await scan(4, 'springtide');
    const protectedCooldown = structuredClone(metadata.timedWorldInfo);
    const expired = await scan(6, 'springtide');
    return {
        delayed,
        recursive,
        firstPasses,
        dry,
        afterDryRun,
        sticky,
        cooldown,
        retry,
        protectedCooldown,
        expired,
        original: original.timedWorldInfo,
        next: metadata.timedWorldInfo ?? null,
    };
}
