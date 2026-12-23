import { expect, openApp } from '../util/e2e-fixtures.ts';
import { prepareGoldenPage } from './golden-utils.ts';

export { chooseOption, sendMessage } from '../journeys/journey-utils.ts';

/** @typedef {import('@playwright/test').Page} Page */

/** @param {Page} page */
export async function openGoldenApp(page) {
    await prepareGoldenPage(page);
    await openApp(page);
    await page.waitForFunction(
        () => document.querySelectorAll('#rm_print_characters_block .character_select').length > 0,
    );
    await page.waitForFunction(() => window['SillyTavern'].getContext().onlineStatus !== 'no_connection');
}

/**
 * @typedef {{group: string} | {avatar: string, chat?: string|null, preset?: string, persona?: string}} Chat
 * A null chat starts a new one. An omitted chat opens the character's last one.
 */

/**
 * @param {Page} page
 * @param {Chat} target
 */
export async function openChat(page, target) {
    await page.evaluate(async (target) => {
        if ('group' in target) {
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(target.group);
            return;
        }

        const { avatar, chat, preset, persona } = target;
        if (preset) {
            const { openai_setting_names } = await import('/scripts/openai.js');
            const { getPresetManager } = await import('/scripts/preset-manager.js');
            const value = openai_setting_names[preset];
            if (value === undefined) throw new Error(`Preset ${preset} is not loaded`);
            await getPresetManager('openai').selectPreset(String(value));
        }

        const script = await import('/script.js');
        const id = script.characters.findIndex((x) => x.avatar === avatar);
        if (id < 0) throw new Error(`Character ${avatar} is not loaded`);
        await script.selectCharacterById(id);
        if (chat === null) {
            await script.doNewChat();
        } else if (chat !== undefined) {
            await script.openCharacterChat(chat);
        }

        // Opening a chat selects the default persona, so switch after it.
        if (persona) {
            const { setUserAvatar } = await import('/scripts/personas.js');
            await setUserAvatar(persona, { toastPersonaNameChange: false });
        }
    }, target);
}

/**
 * @param {Page} page
 * @param {number} id
 * @param {string[]} urls
 */
export async function attachImages(page, id, urls) {
    await page.evaluate(
        ({ id, urls }) => {
            const { extra } = window['SillyTavern'].getContext().chat[id];
            extra.media_display = 'list';
            extra.media = urls.map((url) => ({ type: 'image', url }));
        },
        { id, urls },
    );
}

/** @param {Page} page */
export async function waitForGeneration(page) {
    await page.waitForFunction(() => document.body.dataset.generating === undefined);
}

/**
 * @param {Page} page
 * @param {string} text
 */
export function errorNotice(page, text) {
    return page.locator('.toast-error').filter({ hasText: text });
}

/** @param {Page} page */
export async function waitForGroupIdle(page) {
    await expect
        .poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).is_group_generating))
        .toBe(false);
    await expect(page.locator('#send_but')).toBeVisible();
}

/**
 * @param {Page} page
 * @param {number} id
 */
export function message(page, id) {
    const row = page.locator(`#chat .mes[mesid="${id}"]`);
    return {
        text: row.locator('.mes_text'),
        reasoning: row.locator('.mes_reasoning'),
        /** @param {string} text */
        async edit(text) {
            await row.locator('.mes_edit').dispatchEvent('click');
            await row.locator('#curEditTextarea').fill(text);
            const saved = page.waitForResponse('**/api/chats/save');
            await row.locator('.mes_edit_done').dispatchEvent('click');
            await saved;
        },
    };
}

/**
 * @param {Page} page
 * @param {string} script
 */
export async function runScript(page, script) {
    return page.evaluate(async (script) => {
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        return (await executeSlashCommandsWithOptions(script, { handleParserErrors: false })).pipe;
    }, script);
}

/**
 * @param {Page} page
 * @param {string} text
 */
export async function expandMacros(page, text) {
    return page.evaluate(async (text) => (await import('/script.js')).substituteParams(text), text);
}

/** @param {Page} page */
export async function scriptingRegistry(page) {
    return page.evaluate(async () => {
        const { SlashCommandParser } = await import('/scripts/slash-commands/SlashCommandParser.js');
        const { MacroRegistry } = await import('#shared/macros/MacroRegistry.js');
        const { extensionNames } = await import('/scripts/extensions.js');
        // Read actual lookup keys, including hidden aliases.
        const commands = Object.entries(SlashCommandParser.commands).map(([key, { name }]) =>
            key === name ? key : `${key} -> ${name}`,
        );
        const macros = MacroRegistry.getAllMacros().map(({ name, aliasOf }) =>
            aliasOf ? `${name} -> ${aliasOf}` : name,
        );
        return { extensionNames, commands: commands.sort(), macros: macros.sort() };
    });
}

/** @param {Page} page */
export async function requestEachModel(page) {
    return page.evaluate(async () => {
        const api = await import('/scripts/openai.js');
        const { power_user } = await import('/scripts/power-user.js');
        power_user.request_token_probabilities = true;
        power_user.custom_stopping_strings = JSON.stringify([
            'one',
            'two',
            'three',
            'four',
            'too long for Google',
            'six',
        ]);
        const initial = {
            ...api.oai_settings,
            seed: 42,
            n: 2,
            reasoning_effort: 'max',
            verbosity: 'low',
            media_inlining: true,
            function_calling: false,
            openai_model: 'gpt-6-astra',
            openrouter_model: 'OR_Website',
            openrouter_providers: ['Novita', 'Anthropic'],
            azure_openai_model: 'gpt-4o',
            azure_base_url: 'https://azure.example',
            azure_deployment_name: 'production',
            workers_ai_account_id: 'sample',
            custom_url: 'https://provider.example/v1',
            custom_include_body: 'speaker: {{user}}',
            additional_parameters: { groq: { include_body: 'speaker: {{char}}' } },
            assistant_prefill: 'As {{char}}',
        };
        const limits = {};
        for (const source of Object.values(api.chat_completion_sources)) {
            Object.assign(api.oai_settings, initial, { chat_completion_source: source });
            api.applyModel(source === 'openrouter' ? initial.openrouter_model : api.getChatCompletionModel());
            limits[source] = {
                context: document.querySelector('#openai_max_context').getAttribute('max'),
                temperature: document.querySelector('#temp_openai').getAttribute('max'),
                budget: api.getInputBudget(),
                image: api.isImageInliningSupported(),
                video: api.isVideoInliningSupported(),
                audio: api.isAudioInliningSupported(),
            };
            await api.sendOpenAIRequest('normal', [{ role: 'user', content: 'Hello' }], null);
        }

        // Start each override from the same settings, independent of the last source's slider limits.
        const cases = [
            ['openai', 'o1'],
            ['openai', 'gpt-4-vision-preview'],
            ['openai', 'gpt-5.2', 'auto'],
            ['openai', 'gpt-5.6'],
            ['openai', 'gpt-6-sol', 'min'],
            ['openrouter', 'openai/o3'],
            ['openrouter', 'anthropic/claude-opus-5'],
            ['custom', 'koboldcpp/local'],
            ['xai', 'grok-3-mini'],
            ['xai', 'grok-4-fast-non-reasoning'],
            ['moonshot', 'kimi-k2.5'],
            ['deepseek', 'deepseek-v4-flash', 'min'],
            ['workers_ai', '@cf/meta/llama'],
        ];
        const overrides = [];
        for (const [source, model, effort = 'max'] of cases) {
            const settings = {
                ...initial,
                chat_completion_source: source,
                reasoning_effort: effort,
                stream_openai: true,
            };
            /** @type {Parameters<typeof api.createGenerationParameters>[3]} */
            const messages = [
                { role: 'system', content: 'System' },
                { role: 'user', content: 'Hello' },
            ];
            if (source === 'deepseek') {
                const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,ABCD' } };
                messages.unshift({ role: 'assistant', content: [image] });
            }
            const jsonSchema = source === 'workers_ai' ? { name: 'answer', value: { type: 'object' } } : null;
            const result = await api.createGenerationParameters(settings, model, 'normal', messages, { jsonSchema });
            overrides.push(JSON.stringify(result.generate_data));
        }
        return { limits, overrides };
    });
}

/**
 * Feed the real request readers one byte at a time, including inside UTF-8 characters.
 * @param {Page} page
 * @param {Record<string, {events: object[], source?: string, stop?: boolean, smooth?: boolean, hideThoughts?: boolean, profile?: boolean}>} cases
 */
export async function readReplyStreams(page, cases) {
    return page.evaluate(async (cases) => {
        const { sendOpenAIRequest, oai_settings, chat_completion_sources } = await import('/scripts/openai.js');
        const { ChatCompletionService } = await import('/scripts/custom-request.js');
        const { power_user } = await import('/scripts/power-user.js');
        const original = window.fetch;
        const results = [];
        try {
            for (const [name, sample] of Object.entries(cases)) {
                const source =
                    sample.source ?? Object.values(chat_completion_sources).find((s) => s === name) ?? 'custom';
                Object.assign(oai_settings, {
                    chat_completion_source: source,
                    openai_model: 'gpt-4o',
                    stream_openai: true,
                    function_calling: true,
                    custom_prompt_post_processing: '',
                    n: name === 'swipes' ? 2 : 1,
                    show_thoughts: !sample.hideThoughts,
                });
                power_user.smooth_streaming = !!sample.smooth;
                power_user.smooth_streaming_speed = 100;
                const abort = new AbortController();
                const messages = [{ role: 'user', content: 'Hello' }];
                const frames = [];
                let attempts = 0;
                window.fetch = async (url, options) => {
                    if (url !== '/api/backends/chat-completions/generate') return original(url, options);
                    attempts++;
                    const stream = new ReadableStream({
                        start(controller) {
                            const bytes = new TextEncoder();
                            for (const event of sample.events) {
                                for (const byte of bytes.encode('data: ' + JSON.stringify(event) + '\r\n\r\n')) {
                                    controller.enqueue(Uint8Array.of(byte));
                                }
                            }
                            if (sample.stop) {
                                options.signal.addEventListener('abort', () => controller.error(options.signal.reason));
                            } else {
                                controller.enqueue(bytes.encode('data: [DONE]'));
                                controller.close();
                            }
                        },
                    });
                    return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
                };
                const read = sample.profile
                    ? await ChatCompletionService.sendRequest({
                          chat_completion_source: source,
                          messages,
                          stream: true,
                      })
                    : await sendOpenAIRequest('normal', messages, abort.signal);
                if (typeof read !== 'function') throw new Error('Expected a stream');
                try {
                    for await (const frame of read()) {
                        // State, swipes and tools are live objects shared by successive yields.
                        frames.push(JSON.stringify(frame));
                        if (sample.stop) abort.abort();
                    }
                } catch (error) {
                    if (!(error instanceof Error)) throw error;
                    frames.push(JSON.stringify({ error: error.name, message: error.message }));
                }
                results.push(
                    `    "${name}": { "attempts": ${attempts}, "frames": [\n        ${frames.join(',\n        ')}\n    ] }`,
                );
            }
        } finally {
            window.fetch = original;
        }
        return '{\n' + results.join(',\n') + '\n}\n';
    }, cases);
}

/** @param {Page} page */
export async function prepareRegexScripts(page) {
    return page.evaluate(async () => {
        const { characters, this_chid, chat_metadata } = await import('/script.js');
        const { extension_settings: settings } = await import('/scripts/extensions.js');
        const { oai_settings } = await import('/scripts/openai.js');
        const regex = await import('/scripts/extensions/regex/engine.js');
        const character = characters[this_chid];
        const global = {
            ...settings.regex[0],
            id: 'global',
            scriptName: 'Global',
            findRegex: '/lantern[\\w-]*/g',
            replaceString: '{{match}}-global',
            promptOnly: false,
        };
        settings.regex.push(global);
        oai_settings.extensions.regex_scripts = [
            { ...global, id: 'preset', scriptName: 'Preset', replaceString: '$0-preset', runOnEdit: false },
        ];
        character.data.extensions.regex_scripts = [
            { ...global, id: 'card', scriptName: 'Card', replaceString: '$0-card' },
        ];
        const apply = () => regex.getRegexedString('lantern', regex.regex_placement.USER_INPUT);
        const neither = apply();
        regex.allowScopedScripts(character);
        const card = apply();
        regex.allowPresetScripts(regex.getCurrentPresetAPI(), regex.getCurrentPresetName());
        const both = apply();
        regex.disallowScopedScripts(character);
        const preset = apply();
        regex.allowScopedScripts(character);

        chat_metadata.variables.pattern = 'a.b';
        const captures = [0, 1, 2].map((substituteRegex) =>
            regex.runRegexScript(
                {
                    ...global,
                    findRegex: '/(?<word>Ivy: {{getvar::pattern}})/g',
                    replaceString: '$<word> ($1) {{char}}',
                    trimStrings: ['{{char}}: '],
                    substituteRegex,
                },
                'Ivy: axb, Ivy: a.b',
                { characterOverride: 'Ivy' },
            ),
        );
        return { neither, card, both, preset, captures };
    });
}

/** @param {Page} page */
export async function readMacroBehavior(page) {
    return page.evaluate(async () => {
        const { substituteParams: expand, chat_metadata } = await import('/script.js');
        const { extension_settings } = await import('/scripts/extensions.js');
        const { MacroRegistry } = await import('#shared/macros/MacroRegistry.js');
        const order = MacroRegistry.getAllMacros({ excludeAliases: true })
            .filter((entry) => !entry.source.isExtension)
            .map(({ name, source }) => name + ' @ ' + source.name);

        const pick = '{{pick::pine::ash::elm}}';
        const text = pick + ' / {{if true}}' + pick + '{{/if}} / {{reverse::' + pick + '}}';
        const picks = [expand(text), expand(text)];
        chat_metadata.pick_reroll_seed = 41;
        picks.push(expand(text));

        const variables = [
            expand('{{setvar::tide::3}}{{.tide++}}/{{.tide += 5}}{{getvar::tide}}'),
            expand('{{$wind = 0}}{{$wind ??= {{.tide++}}}} / {{$wind ||= {{.tide++}}}}'),
            expand('{{if .tide}}{{incglobalvar::wind}}{{else}}{{incvar::unused}}{{/if}}'),
            expand('{{setvarindex::boats::0::red}}{{addvar::boats::blue}}{{getvarkey::boats::1}}'),
            expand('{{setglobalvarkey::port::name::West}}{{getglobalvarindex::port::name}}'),
            expand('{{setvar::gone::1}}{{flushvar::gone}}{{varexists::gone}}'),
        ];
        const local = chat_metadata.variables;
        const global = extension_settings.variables.global;
        const context = [
            expand('{{char}} / {{user}} / {{group}} / {{notChar}} / {{model}}'),
            expand('{{original}}|{{original}}|{{dynamic}}|{{DYNAMIC}}', {
                original: 'one',
                dynamicMacros: { Dynamic: 'two' },
                postProcessFn: (s) => '[' + s + ']',
            }),
            expand('{{greeting}} / {{charDescription}} / {{persona}}'),
            expand('{{charDescription}} / {{char}}', { name2Override: 'Guest', replaceCharacterCard: false }),
            expand('{{lastMessageId}} / {{lastCharMessage}} / {{allChatRange}} / {{currentSwipeId}}'),
            expand('{{firstDisplayedMessageId}} / {{isodate}} / {{time::UTC-2}} / {{idleDuration}}'),
            expand('{{maxPrompt}} / {{maxContext}} / {{maxResponse}} / {{isMobile}} / {{hasExtension::memory}}'),
        ];
        const warnings = [];
        const warn = console.warn;
        try {
            console.warn = (label, message, details) => {
                if (label === '[Macro] Warning:') {
                    const { macroName, range, raw, phase, issues } = details;
                    warnings.push({ message, macroName, range, raw, phase, issues });
                } else warn(label, message, details);
            };
            context.push(expand('bad {{space::blue}} / {{roll::bad}} / {{unknownName}}'));
        } finally {
            console.warn = warn;
        }
        return {
            order,
            picks,
            context,
            variables,
            local: { tide: local.tide, boats: local.boats, gone: local.gone, unused: local.unused },
            global: { wind: global.wind, port: global.port },
            warnings,
        };
    });
}

/** @param {Page} page */
export async function readWorldInfoScans(page) {
    return page.evaluate(async () => {
        const { getWorldInfoPrompt } = await import('/scripts/world-info.js');
        const script = await import('/script.js');
        const { event_types, eventSource } = script;
        const passes = [];
        eventSource.on(event_types.WORLDINFO_SCAN_DONE, ({ state, activated, budget }) => {
            passes.push({ state: state.current, entries: [...activated.entries.keys()], overflow: budget.overflowed });
        });
        const scan = async (length, text, dry = false) => {
            const chat = [text, ...Array(length - 1).fill('')];
            const { worldInfoString } = await getWorldInfoPrompt(chat, 1000, dry);
            return worldInfoString;
        };
        const delayed = await scan(1, 'springtide');
        const recursive = await scan(2, 'springtide');
        const firstPasses = passes.splice(0);
        const dry = await scan(3, '', true);
        const afterDryRun = structuredClone(script.chat_metadata.timedWorldInfo);
        const sticky = await scan(3, '');
        const cooldown = await scan(4, 'springtide');
        const retry = await scan(4, 'springtide');
        const protectedCooldown = structuredClone(script.chat_metadata.timedWorldInfo);

        // Replace the active chat metadata while the last scan is loading its books.
        const original = script.chat_metadata;
        eventSource.once(event_types.WORLDINFO_ENTRIES_LOADED, () => script.updateChatMetadata({}, true));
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
            next: script.chat_metadata.timedWorldInfo ?? null,
        };
    });
}

/** @param {Page} page */
export async function swipeRight(page) {
    await page.locator('#chat .mes.last_mes .swipe_right').click();
}

/** @param {Page} page */
export async function stopGeneration(page) {
    await page.locator('#mes_stop').click();
}

/** @param {Page} page */
export async function continueHiddenMessage(page) {
    await runScript(page, '/hide');
    await page.evaluate(async () => {
        await (await import('/script.js')).Generate('continue');
    });
    await expect(page.getByText('Cannot continue a hidden message. Unhide it first.')).toBeVisible();
}
