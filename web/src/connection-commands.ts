import DOMPurify from 'dompurify';
import Fuse from 'fuse.js';
import { toast } from 'svelte-sonner';
import { matchModel, modelSetting } from '#shared/chat-completion-models.js';
import { editChatCompletionSettings } from '#shared/chat-completion-presets.js';
import {
    ADDITIONAL_PARAMETER_FIELDS,
    custom_prompt_post_processing_types as processing,
} from '#shared/generation-parameters.js';
import type { NamedArguments, SlashCommand } from '#shared/slash-commands/SlashCommand.js';
import { isFalseBoolean, isTrueBoolean } from '#shared/strings.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { newIntegrity as newId } from './chat.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import {
    applyProfile,
    capture,
    endpoints,
    included,
    readProfiles,
    sourceFor,
    withProfiles,
    type Command,
    type Profile,
    type ProfileChange,
} from './connection-profiles.ts';
import { fields, string } from './fields.ts';
import { profileStream } from './profile-stream.ts';
import { isSource, presets, providerDraft, saveProvider } from './providers.ts';
import { requestOptions, saveRequestOptions } from './request-options.ts';
import { secretCommands } from './secret-commands.ts';
import { applyPreset, type PresetChange } from './writing-presets.ts';

const none = '<None>';

// The original select shows its first option when a saved preset file is missing.
function selectedPreset(connection: Connection) {
    const { openai } = connection.library;
    return openai.has(connection.presetName) ? connection.presetName : (openai.keys().next().value ?? '');
}

function selectedProxy(settings: Settings | undefined) {
    return string(fields(settings?.selected_proxy).name) || 'None';
}

function profilesFor(host: CommandHost) {
    const manager = readProfiles(host.settings);
    if (!manager) throw new Error('Could not read the saved connection profiles.');
    const { profiles, selectedProfile } = manager;
    const selected = profiles.find((item) => item.id === selectedProfile);
    function find(name: string) {
        if (!name) return selected;
        return (
            profiles.find((item) => item.name === name) ?? new Fuse(profiles, { keys: ['name'] }).search(name)[0]?.item
        );
    }
    return { profiles, selected, find };
}

// /profile-get returns the object in command order, including fields that explicitly clear a setting.
function recordProfile(connection: Connection, name: string, previous?: Profile): Profile {
    const profile: Partial<Profile> & { id: string } = previous
        ? { ...previous, mode: 'cc' }
        : { id: newId(), mode: 'cc', exclude: [] };
    const values = {
        ...capture(connection),
        preset: selectedPreset(connection),
        proxy: selectedProxy(connection.settings),
    };
    for (const command of Object.keys(values) as Command[]) {
        const value = included(values, command);
        if (
            profile.exclude?.includes(command) ||
            (command === 'openrouter-providers' && connection.source !== 'openrouter')
        )
            delete profile[command];
        else if (value !== undefined) profile[command] = value;
        else if (command === 'model') delete profile.model;
    }
    return { ...profile, name };
}

export function connectionCommands(host: CommandHost, connection: Connection): SlashCommand[] {
    async function save(change: ProfileChange | PresetChange) {
        host.signal.throwIfAborted();
        if (connection.dirty) throw new Error('Save or discard your changes in AI before running this command.');
        if (!(await connection.saveConfiguration(change, host.settings)) || !connection.settings)
            throw new Error(connection.error || 'Could not save your connection. Check your settings before retrying.');
        host.settings = connection.settings;
        host.settingsChanged();
    }

    async function edit(changes: Record<string, unknown>, selected?: Settings['selected_proxy']) {
        const settings = structuredClone(host.settings);
        if (selected) settings.selected_proxy = selected;
        editChatCompletionSettings(settings.oai_settings ?? settings, changes);
        await save({ apiId: 'openai', settings });
    }

    async function connect(timeout: number) {
        if (!connection.active || connection.source === 'azure_openai' || host.signal.aborted) return;
        const check = connection.check(false, 'command');
        if (timeout <= 0) return;
        const id = await new Promise<string | undefined>((resolve) => {
            const finish = (model?: string) => {
                clearTimeout(timer);
                host.signal.removeEventListener('abort', cancel);
                resolve(model);
            };
            const cancel = () => finish();
            const timer = setTimeout(cancel, timeout);
            host.signal.addEventListener('abort', cancel);
            void check.then(finish);
        });
        if (id) await edit({ [modelSetting(connection.baseline.source)]: id });
    }

    async function useProfile(args: NamedArguments, value: string) {
        const { profiles, selected, find } = profilesFor(host);
        if (!value) return selected?.name ?? none;
        if (value === none) {
            await save(withProfiles(host.settings, profiles, null));
            return none;
        }
        const item = find(value);
        if (!item || (item.api && !sourceFor(string(item.api)))) {
            toast.warning('Connection profile unavailable.');
            return '';
        }
        const preset = item.preset === selectedPreset(connection) ? { ...item, preset: undefined } : item;
        await save(applyProfile(connection, preset, host.solo.groupContext ? undefined : host.solo.card.avatar));
        const timeout = parseInt(String(args.timeout));
        await connect(isFalseBoolean(String(args.await)) ? 0 : Number.isNaN(timeout) ? 2000 : timeout);
        return item.name;
    }

    const command = (
        name: string,
        callback: (args: NamedArguments, value: string) => string | Promise<string>,
        aliases?: string[],
    ): SlashCommand => ({
        name,
        aliases,
        namedArgumentList: [],
        callback: (args, value) => callback(args, String(value ?? '')),
    });

    return [
        command('api', async (args, value) => {
            if (!value.trim()) return connection.source === 'makersuite' ? 'google' : (connection.source ?? '');
            const source = sourceFor(value);
            if (!source) {
                toast.error('Unknown Chat Completion provider.');
                return '';
            }
            if (source !== connection.source) {
                await save({
                    apiId: 'openai',
                    settings: saveProvider(host.settings, providerDraft(host.settings, source), ''),
                });
                if (!isTrueBoolean(String(args.quiet))) toast.info('Connecting to ' + value + '…');
                await connect(5000);
            }
            return value.trim();
        }),
        command(
            'api-url',
            async (args, value) => {
                const source = args.api || connection.source;
                const [key, choices] = isSource(source) ? (endpoints[source] ?? []) : [];
                const auto = isTrueBoolean(String(args.connect ?? 'true'));
                if (
                    !key ||
                    (value && choices && !choices.includes(value)) ||
                    (value && auto && source !== connection.source)
                ) {
                    if (!isTrueBoolean(String(args.quiet)))
                        toast.warning('Check the API and endpoint, or use connect=false for a different provider.');
                    return '';
                }
                if (!value)
                    return source === 'custom'
                        ? connection.baseline.url
                        : string(fields(connection.baseline.options)[key]);
                await edit({ [key]: value });
                if (auto) await connect(0);
                return value;
            },
            ['server'],
        ),
        command('model', async (args, value) => {
            const { source, model } = connection.baseline;
            if (!value.trim()) return model;
            const choices = connection.choices.choices;
            const match = matchModel(
                source,
                choices,
                value,
                (items, query) => new Fuse(items, { keys: ['text', 'id'] }).search(query)[0]?.item,
            );
            const quiet = isTrueBoolean(String(args.quiet));
            if (!match) {
                if (!quiet) toast.warning(choices.length ? 'Model not found.' : 'Connect first to get a model list.');
                return '';
            }
            if (match.id !== model) await edit({ [modelSetting(source)]: match.id });
            if (!quiet) toast.success('Model set to ' + match.text);
            return match.id;
        }),
        command('proxy', async (_, value) => {
            if (!value) return selectedProxy(host.settings);
            const list = presets(host.settings);
            if (!list.length) list.push({ name: 'None', url: '', password: '' });
            const proxy = new Fuse(list, { keys: ['name'] }).search(value)[0]?.item;
            if (!proxy) {
                toast.warning('Proxy preset not found.');
                return '';
            }
            await edit({ reverse_proxy: proxy.url, proxy_password: proxy.password ?? '' }, proxy);
            return proxy.name;
        }),
        command('preset', async (_, value) => {
            const current = selectedPreset(connection);
            if (!value) return current;
            const names = [...connection.library.openai.keys()];
            const name =
                names.find((name) => name.trim().toLowerCase() === value.trim().toLowerCase()) ??
                new Fuse(names).search(value)[0]?.item;
            const preset = name && connection.library.openai.get(name);
            if (!name || !preset || name === current) return current;
            await save(applyPreset(host.settings, 'openai', name, preset, connection.bindPreset));
            await connect(5000);
            return name;
        }),
        command('openrouter-providers', async (_, value) => {
            if (value) {
                const providers: unknown = JSON.parse(value);
                if (!Array.isArray(providers) || !providers.every((provider) => typeof provider === 'string'))
                    throw new Error('OpenRouter providers must be a JSON array of strings.');
                await edit({ openrouter_providers: providers });
            }
            return JSON.stringify(connection.baseline.options.openrouter_providers);
        }),
        command(
            'prompt-post-processing',
            async (args, value) => {
                const mode = value.trim().toLowerCase();
                if (!mode && !isTrueBoolean(String(args.force)))
                    return connection.baseline.request.custom_prompt_post_processing || 'none';
                const selected = mode === 'none' ? '' : mode;
                if (!Object.values(processing).includes(selected) || selected === processing.CLAUDE)
                    throw new Error('Unknown prompt post-processing mode.');
                await edit({ custom_prompt_post_processing: selected });
                return selected;
            },
            ['ppp'],
        ),
        command(
            'additional-parameters',
            async (args, value) => {
                const settings = structuredClone(host.settings);
                const source = connection.baseline.source;
                const request = requestOptions(settings, source);
                const replace = !!value.trim();
                const named = ADDITIONAL_PARAMETER_FIELDS.some((key) => args[key] !== undefined);
                if (replace || named || isTrueBoolean(String(args.force))) {
                    const values: unknown = replace ? JSON.parse(value) : args;
                    if (!values || typeof values !== 'object' || Array.isArray(values))
                        throw new Error('Expected additional parameters as a JSON object.');
                    for (const key of ADDITIONAL_PARAMETER_FIELDS) {
                        const item = fields(values)[key];
                        if (replace || !named || item !== undefined) request[key] = String(item ?? '');
                    }
                    saveRequestOptions(settings, source, request);
                    await save({ apiId: 'openai', settings });
                }
                const { include_body, exclude_body, include_headers } = request;
                return include_body || exclude_body || include_headers
                    ? JSON.stringify({ include_body, exclude_body, include_headers })
                    : '';
            },
            ['api-params'],
        ),
        ...secretCommands(connection),
        command('profile', useProfile),
        command('profile-list', () =>
            JSON.stringify(
                profilesFor(host)
                    .profiles.map((item) => item.name)
                    .sort((a, b) => a.localeCompare(b)),
            ),
        ),
        command('profile-get', (_, name) => {
            const item = profilesFor(host).find(name);
            return item ? JSON.stringify(item) : '';
        }),
        command('profile-create', async (_, value) => {
            const { profiles } = profilesFor(host);
            const name = DOMPurify.sanitize(value);
            if (!name || name === none || profiles.some((item) => item.name === name)) {
                toast.warning('Enter a unique profile name.');
                return '';
            }
            const item = recordProfile(connection, name);
            profiles.push(item);
            profiles.sort((a, b) => a.name.localeCompare(b.name));
            await save(withProfiles(host.settings, profiles, item.id));
            return name;
        }),
        command('profile-update', async () => {
            const { profiles, selected } = profilesFor(host);
            if (!selected) {
                toast.warning('No profile selected.');
                return '';
            }
            const items = profiles.map((item) =>
                item === selected ? recordProfile(connection, selected.name, selected) : item,
            );
            await save(withProfiles(host.settings, items, selected.id));
            return selected.name;
        }),
        command('profile-genstream', (args, value) => {
            const { profiles, find } = profilesFor(host);
            const name = string(args.profile);
            const item = profiles.find((item) => item.id === name) ?? find(name);
            return profileStream(host, connection, item, args, value);
        }),
    ];
}
