import { proxySupportedSources } from '#shared/generation-parameters.js';
import { isRetiredChatSource } from '#shared/removed-apis.js';
import { readSettings, serializeSettings } from '#shared/settings.js';
import { createSettingsWriter } from '#shared/settings-writer.js';
import { settingsSchema, type Settings, type TagData } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import { canCheck, checkConnection, type ProviderModel } from './provider-status.ts';
import {
    connectionProblem,
    keyName,
    providerDraft,
    saveProvider,
    savedSource,
    selection,
    validAddress,
    type Source,
} from './providers.ts';

export class Connection {
    #writer = createSettingsWriter(localStorage, navigator.locks);
    #settings = $state.raw<Settings>();
    #original = $derived(this.#settings?.oai_settings ?? this.#settings);
    #keys = $state.raw<string[]>();
    draft = $state(providerDraft({}));
    approved = $state('');
    status = $state('');
    checking = $state.raw<AbortController>();
    testing = $state(false);
    generating = $state(false);
    data = $state.raw<ProviderModel[] | null>(null);
    loading = $state.raw<Promise<void>>();
    error = $state('');
    stale = $state(false);
    saved = $state('');
    pending = $state.raw<Promise<boolean>>();
    migrated = $state(false);
    worldNames = $state.raw<string[]>([]);

    get settings() {
        return this.#settings;
    }

    ready = $derived(!!this.#settings);
    userAvatar = $derived(
        typeof this.#settings?.user_avatar === 'string' ? this.#settings.user_avatar : 'user-default.png',
    );
    avatarStyle = $derived.by(() => {
        // Older settings without a choice used circles. New installs explicitly set 1.
        const style = this.#settings?.power_user?.avatar_style;
        return style === 1 || style === 2 || style === 3 ? style : 0;
    });
    background = $derived.by(() => {
        const bg = this.#settings?.background;
        return bg && typeof bg === 'object' && 'name' in bg && typeof bg.name === 'string'
            ? bg.name
            : 'cityscape medieval night.jpg';
    });
    source = $derived(this.#settings && savedSource(this.#settings));
    retired = $derived(isRetiredChatSource(this.#original?.chat_completion_source));
    baseline = $derived(providerDraft(this.#settings ?? {}));
    dirty = $derived(this.ready && (JSON.stringify(this.draft) !== JSON.stringify(this.baseline) || !!this.approved));
    problem = $derived(this.#settings ? connectionProblem(this.#settings) : '');
    active = $derived(!!this.source && !this.problem && this.hasAccess(this.baseline.source));
    endpointChanged = $derived(
        this.draft.source !== this.baseline.source ||
            this.draft.url.trim() !== this.baseline.url ||
            this.draft.proxy.url !== this.baseline.proxy.url ||
            this.draft.proxy.password !== this.baseline.proxy.password,
    );
    choices = $derived.by(() => {
        const { source, model, sort, group, external } = this.draft;
        return selection(
            {
                ...this.#original,
                openrouter_group_models: undefined,
                openrouter_sort_models: undefined,
                sort_models: sort,
                group_models: group,
                show_external_models: external,
            },
            source,
            model,
            this.endpointChanged ? null : this.data,
        );
    });
    #live = $derived(
        this.#settings && this.source && this.data
            ? selection(this.#settings, this.source, this.baseline.model, this.data)
            : null,
    );
    models = $derived(this.#live?.models ?? null);
    // Discarding a suggested replacement must not make an unavailable model usable again.
    modelProblem = $derived(
        this.#live && this.source !== 'custom' && (!this.#live.id || this.#live.id !== this.baseline.model)
            ? 'The saved model is unavailable. Refresh the list or choose a model in AI and save.'
            : '',
    );

    hasAccess(source: Source, proxy = this.baseline.proxy.url) {
        const key = keyName(source, this.#settings ?? {});
        return (
            !key ||
            !!this.#keys?.includes(key) ||
            (key !== 'vertexai_service_account_json' && proxySupportedSources.includes(source) && !!proxy)
        );
    }

    reset(source?: Source) {
        this.cancel();
        this.error = '';
        this.saved = '';
        this.approved = '';
        this.draft = providerDraft(this.#settings ?? {}, source);
    }

    get writingChanged() {
        return (
            this.baseline.limit !== this.draft.limit ||
            this.baseline.temperature !== this.draft.temperature ||
            this.baseline.stream !== this.draft.stream
        );
    }

    checkTab() {
        this.stale = this.#writer.stale();
        if (this.stale) this.cancel();
    }

    load() {
        if (!this.pending) this.loading ??= this.#load();
        return this.loading;
    }

    async #load() {
        this.error = '';
        this.cancel();
        try {
            const keys = api('POST /api/secrets/read', {})
                .then((state) => Object.keys(state).filter((key) => state[key]?.some((entry) => entry.active)))
                .catch(() => undefined);
            const { settings, changed } = await this.#writer.read(async () => {
                const response = await api('POST /api/settings/get', {});
                const loaded = readSettings(response);
                this.worldNames = response.world_names;
                return { settings: settingsSchema.parse(loaded.settings), changed: loaded.changed };
            });
            this.#keys = await keys;
            this.#settings = settings;
            this.data = null;
            this.reset();
            this.migrated = changed;
            this.checkTab();
            // Azure checks send a billable prompt. Only run those on request.
            if (
                this.active &&
                this.source &&
                this.source !== 'azure_openai' &&
                canCheck(this.source) &&
                settings.power_user?.auto_connect
            )
                void this.check();
        } catch {
            this.error = 'Could not load settings. Check the connection or open the current interface.';
        } finally {
            this.loading = undefined;
        }
    }

    cancel() {
        this.checking?.abort();
        this.checking = undefined;
        this.testing = false;
        this.status = '';
    }

    async check(test = false) {
        const settings = this.#settings;
        if (
            !settings ||
            !this.active ||
            this.stale ||
            this.dirty ||
            this.pending ||
            this.checking ||
            (test && (this.generating || this.modelProblem))
        )
            return;
        const controller = new AbortController();
        const { signal } = controller;
        this.checking = controller;
        this.testing = test;
        this.status = '';
        try {
            if (test) {
                const { testReply } = await import('./generation.ts');
                signal.throwIfAborted();
                await testReply(settings, this.models, signal);
                signal.throwIfAborted();
                this.status = 'The model replied.';
            } else {
                const result = await checkConnection(settings, signal);
                signal.throwIfAborted();
                if (result.models) this.data = result.models;
                this.status = result.bypass ? 'No model list. You can still send a test.' : 'Connection checked.';
                if (result.models && !this.dirty && this.choices.id && this.choices.id !== this.draft.model) {
                    this.draft.model = this.choices.id;
                    this.status = 'The model list changed. Check the selection and save to continue.';
                }
            }
        } catch (error) {
            if (!signal.aborted)
                this.status =
                    error instanceof Error && error.message.startsWith('Custom headers')
                        ? error.message
                        : 'Could not connect. Check the provider settings and key.';
        } finally {
            if (!signal.aborted) {
                this.checking = undefined;
                this.testing = false;
            }
        }
    }

    save(writing: boolean) {
        if (!this.#settings || this.stale || this.pending || this.loading) return;
        this.error = '';
        this.saved = '';
        const { source, url, proxy } = this.draft;
        if (
            this.writingChanged &&
            (!Number.isInteger(this.draft.limit) ||
                this.draft.limit < 1 ||
                this.draft.limit > 128000 ||
                !Number.isFinite(this.draft.temperature))
        ) {
            this.error = 'Enter a reply limit between 1 and 128,000 tokens and a valid creativity value.';
            return;
        }
        if (source === 'custom' && !validAddress(url.trim())) {
            this.error = 'Enter a base URL starting with http:// or https://.';
            return;
        }
        const next = saveProvider(this.#settings, $state.snapshot(this.draft), this.approved);
        if (proxySupportedSources.includes(source) && proxy.url && connectionProblem(next)) {
            this.error = connectionProblem(next);
            return;
        }
        this.cancel();
        this.pending = this.#write(next, writing ? 'writing' : 'connection');
    }

    saveTags(
        baseline: Settings,
        changes: TagData & { accountStorage?: Record<string, unknown> },
        preferences?: { tag_sort_mode?: string; bogus_folders?: boolean; tag_import_setting?: number },
    ) {
        if (baseline !== this.#settings || this.stale || this.pending || this.loading) return;
        // Keep both the connection draft and any subsequent tag edits out of this save.
        const { tags, tag_map, accountStorage } = $state.snapshot(changes);
        const next: Settings = { ...baseline, tags, tag_map };
        if (accountStorage) next.accountStorage = accountStorage;
        if (preferences) {
            next.power_user = { ...baseline.power_user, ...preferences };
            // The older setting takes precedence on the current page until a new choice replaces it.
            if (preferences.tag_import_setting !== undefined) delete next.power_user.import_card_tags;
        }
        return this.#savePreferences(next);
    }

    saveAvatarStyle(avatar_style: number) {
        const settings = this.#settings;
        if (!settings || this.stale || this.pending || this.loading) return;
        return this.#savePreferences({ ...settings, power_user: { ...settings.power_user, avatar_style } });
    }

    savePersonas(baseline: Settings, settings: Settings) {
        if (baseline !== this.#settings || this.stale || this.pending || this.loading) return;
        return this.#savePreferences(settings);
    }

    #savePreferences(next: Settings) {
        this.saved = '';
        this.pending = this.#write(next, 'preferences');
        return this.pending;
    }

    async #write(next: Settings, source: 'connection' | 'writing' | 'preferences') {
        try {
            const body = settingsSchema.parse(serializeSettings(next));
            await this.#writer.write(() => api('POST /api/settings/save', { body }));
            if (source !== 'preferences' && this.endpointChanged) this.data = null;
            this.#settings = body;
            this.migrated = false;
            if (source !== 'preferences') {
                this.reset();
                this.saved = source;
            }
            return true;
        } catch {
            this.checkTab();
            if (source !== 'preferences' && !this.stale) {
                this.error = 'Could not save settings. Your edits are still here. Try again.';
            }
            return false;
        } finally {
            this.pending = undefined;
        }
    }
}
