import { isRetiredChatSource } from '#shared/removed-apis.js';
import { readSettings, serializeSettings } from '#shared/settings.js';
import { createSettingsWriter } from '#shared/settings-writer.js';
import * as z from 'zod/mini';
import { settingsSchema, type Settings, type TagData } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';

const endpoint = z.url({ protocol: /^https?$/ });

export class Connection {
    #writer = createSettingsWriter(localStorage, navigator.locks);
    #settings = $state.raw<Settings>();
    #original = $derived(this.#settings?.oai_settings ?? this.#settings);
    url = $state('');
    model = $state('');
    loading = $state.raw<Promise<void>>();
    error = $state('');
    stale = $state(false);
    saved = $state(false);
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
    active = $derived(this.#original?.chat_completion_source === 'custom');
    retired = $derived(isRetiredChatSource(this.#original?.chat_completion_source));
    autoConnect = $derived(this.#settings?.power_user?.auto_connect);
    dirty = $derived(
        this.ready &&
            (this.url !== (this.#original?.custom_url ?? '') || this.model !== (this.#original?.custom_model ?? '')),
    );

    checkTab() {
        this.stale = this.#writer.stale();
    }

    load() {
        if (!this.pending) this.loading ??= this.#load();
        return this.loading;
    }

    async #load() {
        this.error = '';
        try {
            const { settings, changed } = await this.#writer.read(async () => {
                const response = await api('POST /api/settings/get', {});
                const loaded = readSettings(response);
                this.worldNames = response.world_names;
                return { settings: settingsSchema.parse(loaded.settings), changed: loaded.changed };
            });
            const source = settings.oai_settings ?? settings;
            this.#settings = settings;
            this.url = source.custom_url ?? '';
            this.model = source.custom_model ?? '';
            this.migrated = changed;
            this.saved = false;
            this.checkTab();
        } catch {
            this.error = 'Could not load settings. Check the connection or open the current interface.';
        } finally {
            this.loading = undefined;
        }
    }

    save() {
        if (!this.#settings || this.stale || this.pending || this.loading) return;
        this.error = '';
        this.saved = false;
        const url = this.url.trim();
        if (!endpoint.safeParse(url).success) {
            this.error = 'Enter a base URL starting with http:// or https://.';
            return;
        }
        // Never mutate the baseline or add a new section to an older flat file.
        const next = structuredClone(this.#settings);
        next.main_api = 'openai';
        Object.assign(next.oai_settings ?? next, {
            chat_completion_source: 'custom',
            custom_url: url,
            custom_model: this.model,
        });
        this.pending = this.#write(next, 'connection');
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
        this.saved = false;
        this.pending = this.#write(next, 'preferences');
        return this.pending;
    }

    async #write(next: Settings, source: 'connection' | 'preferences') {
        try {
            const body = settingsSchema.parse(serializeSettings(next));
            await this.#writer.write(() => api('POST /api/settings/save', { body }));
            this.#settings = body;
            this.migrated = false;
            if (source === 'connection') {
                this.url = this.url.trim();
                this.saved = true;
            }
            return true;
        } catch {
            this.checkTab();
            if (source === 'connection' && !this.stale) {
                this.error = 'Could not save settings. Your edits are still here. Try again.';
            }
            return false;
        } finally {
            this.pending = undefined;
        }
    }
}
