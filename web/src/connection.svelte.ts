import { proxySupportedSources } from '#shared/generation-parameters.ts';
import { isRetiredChatSource } from '#shared/removed-apis.ts';
import { migrateRegexScripts } from '#shared/regex-commands.ts';
import { migrateAccountStorage } from './account-storage.ts';
import { newIntegrity } from './chat.ts';
import { readThemes, type Theme } from './appearance.ts';
import { regexEnabled } from './regex-script.ts';
import { initTools } from './tool-commands.ts';
import { extensionHost } from './extension-host.svelte.ts';
import { readQuickReplies, type QuickReplySet } from './quick-replies.ts';
import { readSettings, serializeSettings } from '#shared/settings.ts';
import { createSettingsWriter } from '#shared/settings-writer.ts';
import { settingsSchema, type Settings, type TagData } from '../../shared/contracts/settings.ts';
import type { Reply } from '../../shared/contracts/responses.ts';
import { formattingProblem, replyFormatting } from './reply-formatting.ts';
import { writingProblem } from './writing-options.ts';
import { SvelteMap } from 'svelte/reactivity';
import { fields, type Fields } from './fields.ts';
import type { PromptWork } from './prompt-manager.ts';
import type { PromptInspection } from './prompt-inspection.ts';
import type { ProfileChange } from './connection-profiles.ts';
import type { PresetChange } from './writing-presets.ts';
import type { OpenBook } from './lore-files.ts';
import { api } from './api.ts';
import { canCheck, checkConnection, type ProviderModel } from './provider-status.ts';
import {
    connectionProblem,
    endpointChanged,
    keyName,
    providerDraft,
    saveProvider,
    saveWriting,
    savedSource,
    selection,
    type ProviderDraft,
    type Source,
} from './providers.ts';

export class Connection {
    #writer = createSettingsWriter(localStorage, navigator.locks);
    #finishMigration?: () => void;
    #settings = $state.raw<Settings>();
    #original = $derived(this.#settings?.oai_settings ?? this.#settings);
    keys = $state.raw<Reply<'POST /api/secrets/read'>>();
    savingKey = $state(false);
    draft = $state(providerDraft({}));
    approved = $state('');
    status = $state('');
    checkError = $state('');
    checking = $state.raw<AbortController>();
    testing = $state(false);
    composing = $state(false);
    generating = $state(false);
    inspecting = $state(false);
    inspectPrompt = $state.raw<(settings: Settings, signal: AbortSignal) => Promise<PromptInspection>>();
    promptDraft = $state.raw<PromptWork>();
    renderPrompts?: (refresh: boolean) => Promise<void>;
    data = $state.raw<ProviderModel[] | null>(null);
    loading = $state.raw<Promise<void>>();
    error = $state('');
    stale = $state(false);
    saved = $state('');
    pending = $state.raw<Promise<boolean>>();
    migrated = $state(false);
    accountsEnabled = $state(false);
    accountName = $state('');
    library = {
        openai: new SvelteMap<string, Fields>(),
        reasoning: new SvelteMap<string, Fields>(),
    };
    presetName = $derived(this.#original?.preset_settings_openai ?? 'Default');
    bindPreset = $derived(this.#original?.bind_preset_to_connection ?? true);
    worldNames = $state.raw<string[]>([]);
    get extensionsEnabled() {
        return extensionHost.enabled;
    }
    quickReplies = $state.raw<QuickReplySet[]>([]);
    themes = $state.raw<Theme[]>([]);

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
    source = $derived(this.#settings && savedSource(this.#settings));
    retired = $derived(isRetiredChatSource(this.#original?.chat_completion_source));
    baseline = $derived(providerDraft(this.#settings ?? {}));
    dirty = $derived(
        this.ready &&
            (!!this.promptDraft || JSON.stringify(this.draft) !== JSON.stringify(this.baseline) || !!this.approved),
    );
    problem = $derived(this.#settings ? connectionProblem(this.#settings) : '');
    active = $derived(!!this.source && !this.problem && this.hasAccess(this.baseline));
    endpointChanged = $derived(endpointChanged(this.draft, this.baseline));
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
                vertexai_auth_mode: this.draft.options.vertexai_auth_mode,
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
    modelProblem = $derived.by(() => {
        if (!this.active || this.source === 'custom') return '';
        // Azure routes by deployment name. Model detection is optional and billable.
        if (!this.baseline.model)
            return this.source === 'azure_openai' ? '' : 'Check the connection in AI to get a model.';
        if (this.#live && this.#live.id !== this.baseline.model)
            return 'The saved model is unavailable. Refresh the list or choose a model in AI and save.';
        return '';
    });
    notice = $derived(
        this.checkError
            ? 'Connection check failed. Review in AI.'
            : this.source === 'azure_openai' && !this.baseline.model
              ? 'Azure model not detected. Check in AI.'
              : '',
    );

    hasAccess(draft: ProviderDraft) {
        const key = keyName(draft);
        return (
            draft.source === 'custom' ||
            !key ||
            !!this.keys?.[key]?.some((entry) => entry.active) ||
            (key !== 'vertexai_service_account_json' &&
                proxySupportedSources.includes(draft.source) &&
                !!draft.proxy.url)
        );
    }

    async changeKey<T>(key: string, write: () => Promise<T>) {
        this.savingKey = true;
        this.cancel();
        try {
            const previous = this.keys?.[key]?.find((entry) => entry.active)?.id;
            const result = await write();
            // The server selects a replacement when the active key is deleted.
            this.keys = await api('POST /api/secrets/read', {});
            if (!(key in this.keys)) throw new Error('Key list unavailable.');
            if (key === keyName(this.baseline) && previous !== this.keys[key]?.find((entry) => entry.active)?.id)
                this.data = null;
            return result;
        } catch (error) {
            // A write may have succeeded even if we lost its response.
            if (key === keyName(this.baseline)) this.data = null;
            if (this.keys) {
                const remaining = { ...this.keys };
                delete remaining[key];
                this.keys = remaining;
            }
            throw error;
        } finally {
            this.savingKey = false;
        }
    }

    reset(source?: Source) {
        this.cancel();
        this.error = '';
        this.saved = '';
        this.approved = '';
        this.promptDraft = undefined;
        this.draft = providerDraft(this.#settings ?? {}, source);
    }

    get writingChanged() {
        return (
            this.baseline.limit !== this.draft.limit ||
            this.baseline.temperature !== this.draft.temperature ||
            this.baseline.stream !== this.draft.stream ||
            JSON.stringify(this.baseline.writing) !== JSON.stringify(this.draft.writing) ||
            JSON.stringify(this.baseline.utility) !== JSON.stringify(this.draft.utility) ||
            JSON.stringify(this.baseline.formatting) !== JSON.stringify(this.draft.formatting)
        );
    }

    checkTab() {
        // A matching tab revision cannot resolve an interrupted write in this tab.
        this.stale ||= this.#writer.stale();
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
            const keys = api('POST /api/secrets/read', {}).catch(() => undefined);
            const { settings, changed } = await this.#writer.read(async () => {
                const response = await api('POST /api/settings/get', {});
                const loaded = readSettings(response);
                this.accountsEnabled = response.enable_accounts;
                this.worldNames = response.world_names;
                extensionHost.enabled = response.enable_extensions;
                this.quickReplies = readQuickReplies(response.quickReplyPresets);
                this.themes = readThemes(response.themes);
                this.library.openai.clear();
                this.library.reasoning.clear();
                response.openai_setting_names.forEach((name, i) => this.library.openai.set(name, loaded.presets[i]));
                for (const value of response.reasoning) {
                    const template = fields(value);
                    if (typeof template.name === 'string') this.library.reasoning.set(template.name, template);
                }
                const settings = settingsSchema.parse(loaded.settings);
                this.#finishMigration = migrateAccountStorage(settings, localStorage);
                const regex = fields(settings.extension_settings).regex;
                const migrated =
                    regexEnabled(settings) && Array.isArray(regex) && migrateRegexScripts(regex, newIntegrity);
                return { settings, changed: loaded.changed || migrated || !!this.#finishMigration };
            });
            if (settings.firstRun && this.accountsEnabled) {
                const account = await api('GET /api/users/me', {}).catch(() => undefined);
                this.accountName = account?.name ?? '';
            }
            this.keys = await keys;
            this.#settings = settings;
            initTools(settings);
            this.data = null;
            this.reset();
            this.migrated = changed;
            this.stale = this.#writer.stale();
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
            this.error = 'Could not load settings. Check the server connection and try again.';
        } finally {
            this.loading = undefined;
        }
    }

    cancel() {
        this.checking?.abort();
        this.checking = undefined;
        this.testing = false;
        this.status = '';
        this.checkError = '';
    }

    async check(test = false, selection: 'draft' | 'command' = 'draft') {
        const settings = this.#settings;
        if (
            !settings ||
            !this.active ||
            this.stale ||
            this.dirty ||
            this.pending ||
            this.checking ||
            this.savingKey ||
            (test && (this.generating || this.inspecting || this.modelProblem))
        )
            return;
        const controller = new AbortController();
        const { signal } = controller;
        this.checking = controller;
        this.testing = test;
        this.status = '';
        this.checkError = '';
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
                    // A script chooses the live fallback before its following /model, without editing the form.
                    if (selection === 'command') return this.choices.id;
                    this.draft.model = this.choices.id;
                    this.status = 'The model list changed. Check the selection and save to continue.';
                }
            }
        } catch (error) {
            if (!signal.aborted)
                this.checkError =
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
        this.error =
            writingProblem(this.draft.writing, this.baseline.writing) ||
            formattingProblem(this.draft.formatting, this.baseline.formatting);
        if (this.error) return;
        const draft = $state.snapshot(this.draft);
        const next = writing
            ? saveWriting(this.#settings, draft, this.baseline)
            : saveProvider(this.#settings, draft, this.approved);
        if (!writing) this.error = connectionProblem(next);
        if (this.error) return;
        this.cancel();
        this.pending = this.#write(next, writing ? 'writing' : 'connection');
        return this.pending;
    }

    savePrompts(settings: Settings) {
        if (this.stale || this.pending || this.loading || this.generating || this.inspecting) return;
        this.error = '';
        this.pending = this.#write(settings, 'prompts');
        return this.pending;
    }

    saveConfiguration(change: PresetChange | ProfileChange, commandBase?: Settings) {
        // A running script owns the generation lock. Only that script may change its configuration.
        if (
            !this.#settings ||
            this.stale ||
            this.dirty ||
            this.pending ||
            this.loading ||
            (commandBase ? commandBase !== this.#settings : this.generating) ||
            this.inspecting ||
            this.savingKey
        )
            return;
        this.cancel();
        this.error = this.saved = '';
        this.pending = this.#write(change.settings, 'preset', change);
        return this.pending;
    }

    saveTags(
        baseline: Settings,
        changes: TagData & { accountStorage?: Record<string, unknown> },
        preferences?: { tag_sort_mode?: string; bogus_folders?: boolean; tag_import_setting?: number },
    ) {
        // Keep both the connection draft and any subsequent tag edits out of this save.
        const { tags, tag_map, accountStorage } = $state.snapshot(changes);
        const next: Settings = { ...baseline, tags, tag_map };
        if (accountStorage) next.accountStorage = accountStorage;
        if (preferences) {
            next.power_user = { ...baseline.power_user, ...preferences };
            // The older setting takes precedence on the old page until a new choice replaces it.
            if (preferences.tag_import_setting !== undefined) delete next.power_user.import_card_tags;
        }
        return this.savePreferences(baseline, next);
    }

    async renameBook({ name, data }: OpenBook, newName: string) {
        if (this.dirty || this.pending || this.loading || this.stale || this.generating || this.inspecting)
            throw new Error('Finish any settings changes or reload stale settings before renaming a book.');
        // The server updates global, persona and character links in settings.json.
        // Claim the same lock as a settings save, even when the response is lost.
        this.pending = this.#writer
            .write(() => api('POST /api/worldinfo/rename', { body: { name, newName, data } }))
            .then(
                () => true,
                () => false,
            );
        const renamed = await this.pending;
        this.pending = undefined;
        this.stale = true;
        await this.load();
        if (!renamed)
            throw new Error('Could not confirm the rename. Check both books and their links before trying again.');
        if (this.stale) throw new Error('Book renamed. Reload to see the updated links.');
    }

    savePreferences(baseline: Settings, next: Settings) {
        if (baseline !== this.#settings || this.stale || this.pending || this.loading) return;
        this.saved = '';
        this.pending = this.#write(next, 'preferences');
        return this.pending;
    }

    // Older accounts could customize the markers before templates had names.
    // Back them up on the first switch, without writing anything just for opening a chat.
    async #keepCustomMarkers(next: Settings) {
        const previous = this.#settings;
        if (
            !previous ||
            fields(previous.power_user?.reasoning).name !== undefined ||
            !fields(next.power_user?.reasoning).name
        )
            return;
        const { name, prefix, suffix, separator } = replyFormatting(previous).reasoning;
        if (name) return;
        const base = '[Migrated] Custom';
        let label = base;
        for (let i = 2; this.library.reasoning.has(label); i++) {
            const saved = this.library.reasoning.get(label);
            if (saved?.prefix === prefix && saved.suffix === suffix && saved.separator === separator) return;
            label = base + ' ' + i;
        }
        const preset = { name: label, prefix, suffix, separator };
        await api('POST /api/presets/save', { body: { apiId: 'reasoning', name: label, preset } });
        this.library.reasoning.set(label, preset);
    }

    async #write(
        next: Settings | undefined,
        source: 'connection' | 'writing' | 'preferences' | 'preset' | 'prompts',
        change?: PresetChange | ProfileChange,
    ) {
        let written = false;
        let started = false;
        const batch = change && 'kind' in change ? change : undefined;
        try {
            const body = next && settingsSchema.parse(serializeSettings(next));
            // Check the settings revision once for the whole operation. Rename writes
            // the new file and selection before it removes the original.
            await this.#writer.write(async () => {
                started = true;
                // Save the destination of a script move before removing the source.
                // An interrupted move may leave a duplicate, never a missing script.
                const savePreset = async () => {
                    if (!change?.save) return;
                    const { apiId, save } = change;
                    const { name } = await api('POST /api/presets/save', { body: { apiId, ...save } });
                    this.library[apiId].set(name, save.preset);
                    written = true;
                };
                if (batch?.moveFrom !== 'scoped') await batch?.beforeSave?.();
                if (batch?.moveFrom !== 'preset' && change?.save) await savePreset();
                if (body) {
                    await this.#keepCustomMarkers(body);
                    await api('POST /api/settings/save', { body });
                }
                if (batch?.moveFrom === 'preset') await savePreset();
                if (batch?.moveFrom === 'scoped') await batch.beforeSave?.();
                if (change?.remove) {
                    const { apiId, remove: name } = change;
                    await api('POST /api/presets/delete', { body: { apiId, name } });
                    this.library[apiId].delete(name);
                }
            });
            if (body) {
                if (source !== 'preferences' && endpointChanged(providerDraft(body), this.baseline)) this.data = null;
                this.#settings = body;
                this.#finishMigration?.();
                this.#finishMigration = undefined;
                this.migrated = false;
                if (source !== 'preferences') {
                    this.reset();
                    if (source === 'connection' || source === 'writing') this.saved = source;
                }
            }
            return true;
        } catch {
            this.checkTab();
            if (batch) {
                // The server might have committed the settings even if we lost its reply.
                if (started) this.stale = true;
                this.error =
                    batch.kind === 'regex'
                        ? this.stale
                            ? 'Regex changes may be incomplete. Reload to check your scripts.'
                            : 'Could not save your scripts.'
                        : this.stale
                          ? 'Could not finish applying the profile. Reload to check your settings and keys.'
                          : 'Could not save the profile. Try again.';
                return false;
            }
            if (change) {
                this.error = written
                    ? 'The file was saved, but the operation did not finish. Reload to check your settings.'
                    : 'Could not save preset changes. Check the file and try again.';
                if (written || change.remove) this.stale = true;
                return false;
            }
            if (source !== 'preferences' && !this.stale) {
                this.error = 'Could not save settings. Your edits are still here. Try again.';
            }
            return false;
        } finally {
            this.pending = undefined;
        }
    }
}
