/** @param {import('@playwright/test').Page} page */
export async function readGenerationHooks(page) {
    return page.evaluate(async () => {
        const app = await import('/script.js');
        const { event_types: events, eventSource, extension_prompt_types, extension_prompt_roles } = app;
        const { NOTE_MODULE_NAME } = await import('/scripts/authors-note.js');
        const { power_user, persona_description_positions } = await import('/scripts/power-user.js');
        power_user.persona_description_position = persona_description_positions.BOTTOM_AN;

        const hooks = [];
        const note = () => app.extension_prompts[NOTE_MODULE_NAME].value;
        const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0));
        for (const event of [events.GENERATION_STARTED, events.GENERATION_AFTER_COMMANDS]) {
            eventSource.on(event, (type, options, dryRun) => {
                if (!dryRun) hooks.push({ event, type, quietPrompt: options.quiet_prompt });
            });
        }

        // Exercise two real manifest slots. Only the copy sent to the model should change.
        globalThis['SD_ProcessTriggers'] = async (chat) => {
            await nextTurn();
            hooks.push('SD_ProcessTriggers');
            chat.at(-1).mes += ' [intercepted]';
        };
        globalThis['vectors_rearrangeChat'] = (chat) => {
            hooks.push({ vectors_rearrangeChat: chat.at(-1).mes });
        };

        for (const event of [events.WORLDINFO_ENTRIES_LOADED, events.WORLD_INFO_ACTIVATED]) {
            eventSource.on(event, () => hooks.push({ event, note: note() }));
        }
        // Filters run once for the request and again for the prompt breakdown.
        for (const include of [false, true]) {
            app.setExtensionPrompt(
                `filter-${include}`,
                `Include: ${include}`,
                extension_prompt_types.IN_CHAT,
                0,
                false,
                extension_prompt_roles.SYSTEM,
                async () => {
                    await nextTurn();
                    hooks.push({ filter: include });
                    return include;
                },
            );
        }
        eventSource.on(events.CHAT_COMPLETION_PROMPT_READY, async ({ chat, dryRun }) => {
            if (dryRun) return;
            hooks.push({
                event: events.CHAT_COMPLETION_PROMPT_READY,
                note: note(),
                context: app.chat_metadata.lastInContextMessageId ?? null,
            });
            await nextTurn();
            // Both the saved and recomputed marker are zero. Make the intervening update observable.
            app.chat_metadata.lastInContextMessageId = 3;
            chat.push({ role: 'system', content: 'Prompt ready.' });
        });
        eventSource.on(events.GENERATE_AFTER_DATA, async (data, dryRun) => {
            if (dryRun) return;
            hooks.push({
                event: events.GENERATE_AFTER_DATA,
                context: app.chat_metadata.lastInContextMessageId,
                last: data.prompt.at(-1).content,
            });
            await nextTurn();
            data.prompt.push({ role: 'system', content: 'After data.' });
        });

        await app.generateQuietPrompt({ quietPrompt: 'When is the next ferry?', responseLength: 37 });
        hooks.push({ original: app.chat.at(-1).mes });
        return hooks;
    });
}

/** @param {import('@playwright/test').Page} page */
export async function readGenerationStops(page) {
    return page.evaluate(async () => {
        const app = await import('/script.js');
        const hooks = [];
        for (const immediately of [false, true]) {
            globalThis['SD_ProcessTriggers'] = (_chat, _size, abort) => {
                hooks.push({ immediately });
                abort(immediately);
            };
            globalThis['vectors_rearrangeChat'] = () => hooks.push('next interceptor');
            await app.Generate('quiet');
            hooks.push({ generating: app.isGenerating() });
        }

        // A preview skips interceptors, but still awaits both prompt events.
        const marker = 'Preview the lighthouse.';
        const { extra } = app.chat.at(-1);
        extra.title = 'A lantern';
        extra.append_title = true;
        extra.media = [
            { type: 'audio', url: 'wick.wav', title: 'The wick', append_title: true },
            { type: 'audio', url: 'omit.wav', title: 'Not included' },
        ];
        app.chat_metadata.lastInContextMessageId = 7;
        app.eventSource.on(app.event_types.CHAT_COMPLETION_PROMPT_READY, ({ chat, dryRun }) => {
            if (chat.some((item) => item.content === marker)) hooks.push({ ready: dryRun });
        });
        app.eventSource.on(app.event_types.GENERATE_AFTER_DATA, ({ prompt }, dryRun) => {
            if (prompt?.some((item) => item.content === marker)) hooks.push({ after: dryRun, prompt });
        });
        await app.Generate('quiet', { quiet_prompt: marker, skipWIAN: true }, true);
        hooks.push({ context: app.chat_metadata.lastInContextMessageId });
        return hooks;
    });
}
