import { isRetiredChatSource } from '#shared/removed-apis.js';
import { readSettings, serializeSettings } from '#shared/settings.js';
import { createSettingsWriter } from '#shared/settings-writer.js';
import * as z from 'zod/mini';
import { settingsSchema, type Settings } from '../../shared/contracts/settings.ts';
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
        this.pending = this.#write(next);
    }

    async #write(next: Settings) {
        try {
            const body = settingsSchema.parse(serializeSettings(next));
            await this.#writer.write(() => api('POST /api/settings/save', { body }));
            this.#settings = body;
            this.url = this.url.trim();
            this.migrated = false;
            this.saved = true;
            return true;
        } catch {
            this.checkTab();
            if (!this.stale) this.error = 'Could not save settings. Your edits are still here. Try again.';
            return false;
        } finally {
            this.pending = undefined;
        }
    }
}
