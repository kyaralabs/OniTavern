import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { sync as writeFileAtomicSync } from 'write-file-atomic';

import type { UserDirectoryList } from '../users.ts';
import { type Context, createRouter, getUser, send, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { color, getConfigValue } from '../util.ts';
import { readJsonFile, replaceJsonFile } from '../json-files.ts';
import { SETTINGS_FILE } from '../constants.ts';

export const SECRETS_FILE = 'secrets.json';

/**
 * Secret keys of APIs that are no longer supported: AI Horde, NovelAI, Translate, web search adapters, image and voice providers
 * and the Text Completion types whose servers nothing else calls. Saved values are deleted at startup.
 */
const REMOVED_SECRET_KEYS = [
    'api_key_azure_tts',
    'minimax_group_id',
    'volcengine_app_id',
    'volcengine_access_key',
    'api_key_serpapi',
    'api_key_serper',
    'api_key_tavily',
    'deepl',
    'libre',
    'libre_url',
    'lingva_url',
    'oneringtranslator_url',
    'deeplx_url',
    'api_key_horde',
    'api_key_novel',
    'api_key_mancer',
    'api_key_aphrodite',
    'api_key_tabby',
    'api_key_infermaticai',
    'api_key_dreamgen',
    'api_key_featherless',
    'api_key_generic',
    'api_key_stability',
    'api_key_huggingface',
    'api_key_bfl',
    'api_key_falai',
    'api_key_comfy_runpod',
];

/**
 * Text Completion types whose users move to the Custom Chat Completion source, which uses
 * `api_key_custom`, and the secret key each of them used (null if it had none).
 */
const TEXT_COMPLETION_SECRET_KEYS: Record<string, string | null> = {
    ooba: 'api_key_ooba',
    vllm: 'api_key_vllm',
    aphrodite: 'api_key_aphrodite',
    tabby: 'api_key_tabby',
    koboldcpp: 'api_key_koboldcpp',
    llamacpp: 'api_key_llamacpp',
    mancer: 'api_key_mancer',
    togetherai: 'api_key_togetherai',
    infermaticai: 'api_key_infermaticai',
    dreamgen: 'api_key_dreamgen',
    featherless: 'api_key_featherless',
    huggingface: 'api_key_huggingface',
    generic: 'api_key_generic',
    ollama: null,
};
export const SECRET_KEYS = {
    _MIGRATED: '_migrated',
    VLLM: 'api_key_vllm',
    OPENAI: 'api_key_openai',
    CLAUDE: 'api_key_claude',
    OPENROUTER: 'api_key_openrouter',
    AI21: 'api_key_ai21',
    MAKERSUITE: 'api_key_makersuite',
    VERTEXAI: 'api_key_vertexai',
    TOGETHERAI: 'api_key_togetherai',
    MISTRALAI: 'api_key_mistralai',
    CUSTOM: 'api_key_custom',
    OOBA: 'api_key_ooba',
    NOMICAI: 'api_key_nomicai',
    KOBOLDCPP: 'api_key_koboldcpp',
    LLAMACPP: 'api_key_llamacpp',
    COHERE: 'api_key_cohere',
    PERPLEXITY: 'api_key_perplexity',
    GROQ: 'api_key_groq',
    CUSTOM_OPENAI_TTS: 'api_key_custom_openai_tts',
    CHUTES: 'api_key_chutes',
    ELECTRONHUB: 'api_key_electronhub',
    NANOGPT: 'api_key_nanogpt',
    DEEPSEEK: 'api_key_deepseek',
    AIMLAPI: 'api_key_aimlapi',
    XAI: 'api_key_xai',
    FIREWORKS: 'api_key_fireworks',
    VERTEXAI_SERVICE_ACCOUNT: 'vertexai_service_account_json',
    MINIMAX: 'api_key_minimax',
    MOONSHOT: 'api_key_moonshot',
    // Keep saved keys accessible by ID after retiring the chat source.
    COMETAPI: 'api_key_cometapi',
    AZURE_OPENAI: 'api_key_azure_openai',
    ZAI: 'api_key_zai',
    SILICONFLOW: 'api_key_siliconflow',
    ELEVENLABS: 'api_key_elevenlabs',
    POLLINATIONS: 'api_key_pollinations',
    WORKERS_AI: 'api_key_workers_ai',
};

type SecretDirectories = Pick<UserDirectoryList, 'root' | 'backups'>;
type SecretValue = {
    id: string;
    value: string;
    label: string | null;
    active: boolean;
};
type SecretKeys = Record<string, SecretValue[]>;

/** The browser gets masked values unless the host explicitly allows key exposure. */
export type SecretStateMap = Record<string, SecretValue[] | null>;

type ConnectionProfile = { mode?: string; api?: string; 'secret-id'?: string };
type LegacySettings = {
    main_api?: string;
    api_use_mancer_webui?: boolean;
    textgenerationwebui_settings?: { type?: string };
    extension_settings?: {
        connectionManager?: { profiles?: ConnectionProfile[] };
        tts?: { ElevenLabs?: { multilingual?: boolean; model?: string; apiKey?: string } };
    };
};

export const allowKeysExposure = getConfigValue('allowKeysExposure', false, 'boolean');

class SecretManager {
    private readonly directories: SecretDirectories;
    private readonly filePath: string;

    constructor(directories: SecretDirectories) {
        this.directories = directories;
        this.filePath = path.join(directories.root, SECRETS_FILE);
    }

    /** Create an empty secrets file on first use. */
    private readSecretsFile(): SecretKeys {
        if (!fs.existsSync(this.filePath)) {
            writeFileAtomicSync(this.filePath, '{}', 'utf-8');
        }
        return JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
    }

    /** Writes secrets to the file atomically. */
    private writeSecretsFile(secrets: SecretKeys) {
        writeFileAtomicSync(this.filePath, JSON.stringify(secrets, null, 4), 'utf-8');
    }

    private deactivateAllSecrets(secretArray: SecretValue[]) {
        for (const secret of secretArray) secret.active = false;
    }

    private hasSecretKey(secrets: SecretKeys, key: string): boolean {
        return Object.hasOwn(secrets, key) && Array.isArray(secrets[key]);
    }

    /** Only the last three characters of values longer than ten characters remain visible by default. */
    private getMaskedValue(value: string): string {
        // No masking if exposure is allowed
        if (allowKeysExposure) {
            return value;
        }
        const threshold = 10;
        const exposedChars = 3;
        const placeholder = '*';
        if (value.length <= threshold) {
            return placeholder.repeat(threshold);
        }
        const visibleEnd = value.slice(-exposedChars);
        const maskedMiddle = placeholder.repeat(threshold - exposedChars);
        return `${maskedMiddle}${visibleEnd}`;
    }

    /** Writes a secret to the secrets file */
    writeSecret(key: string, value: string, label: string | null = 'Unlabeled'): string {
        const secrets = this.readSecretsFile();

        if (!Array.isArray(secrets[key])) {
            secrets[key] = [];
        }

        this.deactivateAllSecrets(secrets[key]);

        const secret = {
            id: randomUUID(),
            value,
            label,
            active: true,
        };
        secrets[key].push(secret);

        this.writeSecretsFile(secrets);
        return secret.id;
    }

    /** Deletes a secret from the secrets file by its ID */
    deleteSecret(key: string, id?: string | null) {
        if (!fs.existsSync(this.filePath)) {
            return;
        }

        const secrets = this.readSecretsFile();

        if (!this.hasSecretKey(secrets, key)) {
            return;
        }

        const secretArray = secrets[key];
        const targetIndex = secretArray.findIndex((s) => (id ? s.id === id : s.active));

        // Delete the secret if found
        if (targetIndex !== -1) {
            secretArray.splice(targetIndex, 1);
        }

        // Reactivate the first secret if none are active
        if (secretArray.length && !secretArray.some((s) => s.active)) {
            secretArray[0].active = true;
        }

        // Remove the key if no secrets left
        if (secretArray.length === 0) {
            delete secrets[key];
        }

        this.writeSecretsFile(secrets);
    }

    /** Reads the named secret, or the active one by default. Missing secrets return an empty string. */
    readSecret(key: string, id?: string | null): string {
        if (!fs.existsSync(this.filePath)) {
            return '';
        }

        const secrets = this.readSecretsFile();
        const secretArray = secrets[key];

        if (Array.isArray(secretArray) && secretArray.length > 0) {
            const activeSecret = secretArray.find((s) => (id ? s.id === id : s.active));
            return activeSecret?.value || '';
        }

        return '';
    }

    private findSecret(secrets: SecretKeys, key: string, id: string) {
        if (!this.hasSecretKey(secrets, key)) return;
        const secret = secrets[key].find((entry) => entry.id === id);
        if (!secret) console.warn(`Secret with ID ${id} not found for key ${key}`);
        return secret;
    }

    /** Activates a specific secret by ID for a given key */
    rotateSecret(key: string, id: string) {
        if (!fs.existsSync(this.filePath)) return;

        const secrets = this.readSecretsFile();
        const secret = this.findSecret(secrets, key, id);
        if (!secret) return;

        this.deactivateAllSecrets(secrets[key]);
        secret.active = true;
        this.writeSecretsFile(secrets);
    }

    /** Renames a secret by its ID */
    renameSecret(key: string, id: string, label: string) {
        const secrets = this.readSecretsFile();
        const secret = this.findSecret(secrets, key, id);
        if (!secret) return;

        secret.label = label;
        this.writeSecretsFile(secrets);
    }

    /** Gets the state of all secrets (whether they exist or not) */
    getSecretState(): SecretStateMap {
        const secrets = this.readSecretsFile();

        const state: SecretStateMap = {};

        for (const key of Object.values(SECRET_KEYS)) {
            // Skip migration marker
            if (key === SECRET_KEYS._MIGRATED) {
                continue;
            }
            const value = secrets[key];
            if (Array.isArray(value) && value.length > 0) {
                state[key] = value.map((secret) => ({
                    id: secret.id,
                    value: this.getMaskedValue(secret.value),
                    label: secret.label,
                    active: secret.active,
                }));
            } else {
                // No secrets for this key
                state[key] = null;
            }
        }

        return state;
    }

    /** Returns the active value for each key when exposure is enabled. */
    getActiveSecrets(): Record<string, string> {
        const result: Record<string, string> = {};
        for (const [key, values] of Object.entries(this.readSecretsFile())) {
            if (key === SECRET_KEYS._MIGRATED || !Array.isArray(values)) continue;
            const active = values.find((secret) => secret.active);
            if (active) result[key] = active.value;
        }
        return result;
    }

    /**
     * Migrates legacy flat secrets format to new format
     */
    migrateFlatSecrets() {
        if (!fs.existsSync(this.filePath)) {
            return;
        }

        const fileContents = fs.readFileSync(this.filePath, 'utf8');
        const secrets: Record<string, unknown> = JSON.parse(fileContents);
        const values = Object.values(secrets);

        // Check if already migrated
        if (secrets[SECRET_KEYS._MIGRATED] || values.length === 0 || values.some((v) => Array.isArray(v))) {
            return;
        }

        const migratedSecrets: SecretKeys = {};

        for (const [key, value] of Object.entries(secrets)) {
            if (typeof value === 'string' && value.trim()) {
                migratedSecrets[key] = [
                    {
                        id: randomUUID(),
                        value,
                        label: key,
                        active: true,
                    },
                ];
            }
        }

        // Mark as migrated
        migratedSecrets[SECRET_KEYS._MIGRATED] = [];

        // Save backup of the old secrets file
        const backupFilePath = path.join(this.directories.backups, `secrets_migration_${Date.now()}.json`);
        fs.cpSync(this.filePath, backupFilePath);

        this.writeSecretsFile(migratedSecrets);
        console.info(color.green('Secrets migrated successfully, old secrets backed up to:'), backupFilePath);
    }

    /**
     * Deletes the saved secrets of APIs that are no longer supported.
     * Before that, gives the Custom Chat Completion source the keys that Text Completion used
     * (see {@link copyTextCompletionKeysToCustom}).
     * Does nothing when there is nothing to change, so it only changes the files once.
     */
    deleteRemovedSecrets() {
        if (!fs.existsSync(this.filePath)) {
            return;
        }

        const secrets = this.readSecretsFile();
        const before = JSON.stringify(secrets);
        const { copiedKeys, usesTextCompletion } = this.copyTextCompletionKeysToCustom(secrets);
        // Keep the Text Completion keys until the browser has saved the migrated settings,
        // so that copying them again at the next startup gives the same result.
        const keptKeys = usesTextCompletion ? Object.values(TEXT_COMPLETION_SECRET_KEYS) : [];
        const removedKeys = REMOVED_SECRET_KEYS.filter((key) => Object.hasOwn(secrets, key) && !keptKeys.includes(key));

        for (const key of removedKeys) {
            delete secrets[key];
        }

        if (JSON.stringify(secrets) === before) {
            return;
        }

        this.writeSecretsFile(secrets);

        if (copiedKeys.length > 0) {
            console.info(
                `Copied ${copiedKeys.join(', ')} to ${SECRET_KEYS.CUSTOM} in ${this.filePath}, because Text Completion now uses the Custom Chat Completion source`,
            );
        }

        if (removedKeys.length > 0) {
            console.info(
                `Deleted saved secrets of APIs that are no longer supported (${removedKeys.join(', ')}) from ${this.filePath}`,
            );
        }
    }

    /**
     * Gives the Custom Chat Completion source, which replaces Text Completion, the keys Text Completion used.
     * - If the settings still select Text Completion, the keys of its type become Custom keys, keeping which one
     *   is active, and the Custom keys saved before are made inactive, so they are not sent to the new server.
     *   Settings that select KoboldAI Classic, which moves to KoboldCpp's URL, get the KoboldCpp keys the same way.
     * - The key that a Text Completion connection profile names is copied as an inactive Custom key with the same ID.
     *   A profile that names no key is given the ID of its type's active key, so it keeps using that key.
     * Does nothing once the settings no longer use Text Completion. Gives the same result if run again before that.
     * @param secrets Secrets read from the file. Changed in place.
     * @returns Keys copied to the Custom source, and whether the settings still use Text Completion.
     */
    private copyTextCompletionKeysToCustom(secrets: SecretKeys): { copiedKeys: string[]; usesTextCompletion: boolean } {
        const settingsPath = path.join(this.directories.root, SETTINGS_FILE);
        const settings = readLegacySettings(settingsPath);
        if (!settings) return { copiedKeys: [], usesTextCompletion: false };

        const customKeys = Array.isArray(secrets[SECRET_KEYS.CUSTOM]) ? secrets[SECRET_KEYS.CUSTOM] : [];
        const copiedKeys = new Set<string>();
        const getKey = (type: string) =>
            Object.hasOwn(TEXT_COMPLETION_SECRET_KEYS, type) ? TEXT_COMPLETION_SECRET_KEYS[type] : undefined;
        const getEntries = (key: string) => (Array.isArray(secrets[key]) ? secrets[key] : []);
        const copyEntry = (key: string, entry: SecretValue) => {
            let customEntry = customKeys.find((s) => s.id === entry.id);
            if (!customEntry) {
                customEntry = { ...entry, active: false };
                customKeys.push(customEntry);
                copiedKeys.add(key);
            }
            return customEntry;
        };

        const mainApi = settings?.main_api;
        if (mainApi === 'textgenerationwebui' || mainApi === 'kobold') {
            // Very old settings files mark Mancer with a flag of their own.
            const type =
                mainApi === 'kobold'
                    ? 'koboldcpp'
                    : settings.api_use_mancer_webui
                      ? 'mancer'
                      : settings.textgenerationwebui_settings?.type || 'ooba';
            const key = getKey(type);
            // Even a known provider with no key (Ollama) must deactivate old Custom keys.
            if (key !== undefined) this.deactivateAllSecrets(customKeys);
            if (key) {
                for (const entry of getEntries(key)) {
                    copyEntry(key, entry).active = !!entry.active;
                }
            }
        }

        const profiles = settings?.extension_settings?.connectionManager?.profiles;
        let settingsChanged = false;
        let usesTextCompletion = mainApi === 'textgenerationwebui' || mainApi === 'kobold';
        for (const profile of Array.isArray(profiles) ? profiles : []) {
            if (profile?.mode !== 'tc') {
                continue;
            }

            usesTextCompletion = true;

            const api = String(profile.api ?? '').toLowerCase();
            const key = getKey(['kcpp', 'kobold'].includes(api) ? 'koboldcpp' : api);
            if (!key) continue;
            const entries = getEntries(key);
            const entry = profile['secret-id']
                ? entries.find((s) => s.id === profile['secret-id'])
                : entries.find((s) => s.active);
            if (!entry) {
                continue;
            }

            if (!profile['secret-id']) {
                profile['secret-id'] = entry.id;
                settingsChanged = true;
            }
            copyEntry(key, entry);
        }

        if (customKeys.length > 0) {
            secrets[SECRET_KEYS.CUSTOM] = customKeys;
        }

        if (settingsChanged) {
            writeFileAtomicSync(settingsPath, JSON.stringify(settings, null, 4), 'utf8');
            console.info(
                `Saved the key each Text Completion connection profile uses in ${settingsPath}, because Text Completion now uses the Custom Chat Completion source`,
            );
        }

        return { copiedKeys: [...copiedKeys], usesTextCompletion };
    }
}

function readLegacySettings(file: string) {
    try {
        return readJsonFile(file) as LegacySettings | undefined;
    } catch {
        return undefined;
    }
}

function voiceModel(multilingual: boolean) {
    return multilingual ? 'eleven_multilingual_v1' : 'eleven_monolingual_v1';
}

// A tab open before the first speech request can still hold the old fields.
// Reconcile only an upgrade already on disk. A different key must survive.
export function keepVoiceMigration(directories: SecretDirectories, settings: LegacySettings) {
    const draft = settings?.extension_settings?.tts?.ElevenLabs;
    if (!draft || (draft.apiKey === undefined && draft.multilingual === undefined)) return;
    const saved = readLegacySettings(path.join(directories.root, SETTINGS_FILE))?.extension_settings?.tts?.ElevenLabs;
    if (!saved) return;
    if (draft.apiKey && saved.apiKey === undefined) {
        if (draft.apiKey === readSecret(directories, SECRET_KEYS.ELEVENLABS)) delete draft.apiKey;
    }
    if (
        draft.multilingual !== undefined &&
        saved.multilingual === undefined &&
        saved.model === voiceModel(draft.multilingual)
    ) {
        draft.model = saved.model;
        delete draft.multilingual;
    }
}

// Older versions kept the ElevenLabs key in the provider options. Migrate
// only when speech is used, never at startup or while opening a chat.
export function elevenLabsKey(directories: SecretDirectories) {
    const manager = new SecretManager(directories);
    const key = SECRET_KEYS.ELEVENLABS;
    let active = manager.readSecret(key);
    const file = path.join(directories.root, SETTINGS_FILE);
    const settings = readLegacySettings(file);
    const voice = settings?.extension_settings?.tts?.ElevenLabs;
    if (!voice) return active;

    let changed = false;
    if (typeof voice.apiKey === 'string' && voice.apiKey) {
        if (!active) {
            manager.writeSecret(key, voice.apiKey);
            active = manager.readSecret(key);
        }
        if (voice.apiKey === active) {
            delete voice.apiKey;
            changed = true;
        }
    }
    if (voice.multilingual !== undefined) {
        voice.model = voiceModel(voice.multilingual);
        delete voice.multilingual;
        changed = true;
    }
    if (changed) replaceJsonFile(file, settings);
    return active;
}

/** Reads a secret from the secrets file */
export function readSecret(directories: SecretDirectories, key: string, id?: string | null): string {
    return new SecretManager(directories).readSecret(key, id);
}

/**
 * Deletes the saved secrets of APIs that are no longer supported for all user directories, after giving their Text Completion keys to the Custom source.
 * Run it after {@link migrateFlatSecrets}.
 */
export function deleteRemovedSecrets(directoriesList: SecretDirectories[]) {
    for (const directories of directoriesList) {
        try {
            const manager = new SecretManager(directories);
            manager.deleteRemovedSecrets();
        } catch (error) {
            console.warn(color.red(`Failed to delete removed secrets for ${directories.root}:`), error);
        }
    }
}

/** Migrates legacy flat secrets format to the new format for all user directories */
export function migrateFlatSecrets(directoriesList: SecretDirectories[]) {
    for (const directories of directoriesList) {
        try {
            const manager = new SecretManager(directories);
            manager.migrateFlatSecrets();
        } catch (error) {
            console.warn(color.red(`Failed to migrate secrets for ${directories.root}:`), error);
        }
    }
}

export const router = createRouter();

function managerFor(c: Context) {
    return new SecretManager(getUser(c).directories);
}

router.post('/write', (c) => {
    try {
        const { key, value, label } = getBody<'POST /api/secrets/write'>(c);

        if (!key) {
            return send(c, 'Invalid key or value', 400);
        }

        const id = managerFor(c).writeSecret(key, value, label);

        return send(c, { id });
    } catch (error) {
        console.error('Error writing secret:', error);
        return sendStatus(c, 500);
    }
});

router.post('/read', (c) => {
    try {
        return send(c, managerFor(c).getSecretState());
    } catch (error) {
        console.error('Error reading secret state:', error);
        return send(c, {});
    }
});

router.post('/view', (c) => {
    try {
        if (!allowKeysExposure) {
            console.error('secrets.json could not be viewed unless allowKeysExposure in config.yaml is set to true');
            return sendStatus(c, 403);
        }

        return send(c, managerFor(c).getActiveSecrets());
    } catch (error) {
        console.error('Error viewing secrets:', error);
        return sendStatus(c, 500);
    }
});

router.post('/find', (c) => {
    try {
        const { key, id } = getBody<'POST /api/secrets/find'>(c);

        if (!key) {
            return send(c, 'Key is required', 400);
        }

        if (!allowKeysExposure) {
            console.error('Cannot fetch secrets unless allowKeysExposure in config.yaml is set to true');
            return sendStatus(c, 403);
        }

        const manager = managerFor(c);
        const state = manager.getSecretState();

        if (!state[key]) {
            return sendStatus(c, 404);
        }

        const secretValue = manager.readSecret(key, id);
        return send(c, { value: secretValue });
    } catch (error) {
        console.error('Error finding secret:', error);
        return sendStatus(c, 500);
    }
});

router.post('/delete', (c) => {
    try {
        const { key, id } = getBody<'POST /api/secrets/delete'>(c);

        if (!key) {
            return send(c, 'Key and ID are required', 400);
        }

        managerFor(c).deleteSecret(key, id);

        return sendStatus(c, 204);
    } catch (error) {
        console.error('Error deleting secret:', error);
        return sendStatus(c, 500);
    }
});

router.post('/rotate', (c) => {
    try {
        const { key, id } = getBody<'POST /api/secrets/rotate'>(c);

        if (!key || !id) {
            return send(c, 'Key and ID are required', 400);
        }

        managerFor(c).rotateSecret(key, id);

        return sendStatus(c, 204);
    } catch (error) {
        console.error('Error rotating secret:', error);
        return sendStatus(c, 500);
    }
});

router.post('/rename', (c) => {
    try {
        const { key, id, label } = getBody<'POST /api/secrets/rename'>(c);

        if (!key || !id || !label) {
            return send(c, 'Key, ID, and label are required', 400);
        }

        managerFor(c).renameSecret(key, id, label);

        return sendStatus(c, 204);
    } catch (error) {
        console.error('Error renaming secret:', error);
        return sendStatus(c, 500);
    }
});

router.post('/settings', (c) => send(c, { allowKeysExposure }));
