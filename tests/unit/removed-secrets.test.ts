import { beforeAll, afterAll, describe, test, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SecretStateMap } from '../../src/endpoints/secrets.ts';

// secrets.ts reads this config value at module load. Environment variables take precedence over
// config.yaml, so setting it here lets the module import without a config file.
process.env.SILLYTAVERN_ALLOWKEYSEXPOSURE = 'false';

let secrets: typeof import('../../src/endpoints/secrets.ts');
let workDir: string;

beforeAll(async () => {
    secrets = await import('../../src/endpoints/secrets.ts');
    workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-secrets-'));
});

afterAll(() => {
    fs.rmSync(workDir, { recursive: true, force: true });
});

/**
 * Writes a user's settings and secrets, runs the startup clean-up, and returns the secrets file.
 * Replaces the settings in place with the contents of settings.json after the clean-up.
 */
function runCleanUp(settings: object, saved: SecretStateMap): SecretStateMap {
    const root = fs.mkdtempSync(path.join(workDir, 'user-'));
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify(settings));
    fs.writeFileSync(path.join(root, 'secrets.json'), JSON.stringify(saved));
    secrets.deleteRemovedSecrets([{ root, backups: root }]);
    Object.assign(settings, JSON.parse(fs.readFileSync(path.join(root, 'settings.json'), 'utf8')));
    return JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8'));
}

const key = (value: string) => [{ id: `id-${value}`, value, label: value, active: true }];

test('using ElevenLabs transfers a legacy key once and preserves the other provider options', () => {
    const root = fs.mkdtempSync(path.join(workDir, 'voice-'));
    const directories = { root, backups: root };
    const file = path.join(root, 'settings.json');
    const voice = { apiKey: 'fixture', multilingual: true, voiceMap: { Mira: 'fixture-voice' } };
    const draft = { extension_settings: { tts: { ElevenLabs: voice } } };
    fs.writeFileSync(file, JSON.stringify(draft));
    secrets.keepVoiceMigration(directories, draft);
    expect(voice.apiKey).toBe('fixture');
    expect(secrets.elevenLabsKey(directories)).toBe('fixture');
    expect(secrets.readSecret(directories, secrets.SECRET_KEYS.ELEVENLABS)).toBe('fixture');
    secrets.keepVoiceMigration(directories, draft);
    expect(draft).toEqual(JSON.parse(fs.readFileSync(file, 'utf8')));
    expect(voice).toEqual({
        model: 'eleven_multilingual_v1',
        voiceMap: { Mira: 'fixture-voice' },
    });
    expect(secrets.elevenLabsKey(directories)).toBe('fixture');
    expect(JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8')).api_key_elevenlabs).toHaveLength(1);
});

test('startup removes standalone search keys and keeps shared provider keys', () => {
    const shared = { api_key_zai: key('Z.AI'), api_key_koboldcpp: key('KoboldCpp') };
    expect(
        runCleanUp(
            {},
            {
                ...shared,
                api_key_serpapi: key('SerpApi'),
                api_key_serper: key('Serper'),
                api_key_tavily: key('Tavily'),
            },
        ),
    ).toEqual(shared);
});

test('startup removes image-only keys and keeps keys used for vectors and chat', () => {
    const shared = { api_key_togetherai: key('Together AI'), api_key_zai: key('Z.AI') };
    expect(
        runCleanUp(
            {},
            {
                ...shared,
                api_key_stability: key('Stability'),
                api_key_huggingface: key('Hugging Face'),
                api_key_bfl: key('BFL'),
                api_key_falai: key('FAL.AI'),
                api_key_comfy_runpod: key('RunPod'),
            },
        ),
    ).toEqual(shared);
});

test('startup removes voice-only secrets and keeps shared provider keys', () => {
    const shared = {
        api_key_minimax: key('MiniMax'),
        api_key_chutes: key('Chutes'),
        api_key_electronhub: key('Electron Hub'),
        api_key_pollinations: key('Pollinations'),
    };
    expect(
        runCleanUp(
            {},
            {
                ...shared,
                api_key_azure_tts: key('Azure TTS'),
                minimax_group_id: key('Group'),
                volcengine_app_id: key('App'),
                volcengine_access_key: key('Access'),
            },
        ),
    ).toEqual(shared);
});

test('startup removes translation credentials and addresses and keeps other keys', () => {
    const saved = {
        deepl: key('DeepL'),
        libre: key('LibreTranslate'),
        libre_url: key('Libre URL'),
        lingva_url: key('Lingva'),
        oneringtranslator_url: key('OneRing'),
        deeplx_url: key('DeepLX'),
        api_key_openai: key('OpenAI'),
    };
    expect(runCleanUp({}, saved)).toEqual({ api_key_openai: key('OpenAI') });
});

describe('startup clean-up of Text Completion secrets', () => {
    test('copies the key of the selected Text Completion type to the Custom source', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'tabby' } },
            { api_key_tabby: key('tabby'), api_key_mancer: key('mancer'), api_key_openai: key('openai') },
        );
        // The Text Completion keys stay until the browser saves the migrated settings.
        expect(result).toEqual({
            api_key_custom: key('tabby'),
            api_key_tabby: key('tabby'),
            api_key_mancer: key('mancer'),
            api_key_openai: key('openai'),
        });
    });

    test('gives the same result at a second startup, then deletes the keys once the settings are migrated', () => {
        const root = fs.mkdtempSync(path.join(workDir, 'user-'));
        const write = (name: string, data: object) => fs.writeFileSync(path.join(root, name), JSON.stringify(data));
        const run = () => {
            secrets.deleteRemovedSecrets([{ root, backups: root }]);
            return JSON.parse(fs.readFileSync(path.join(root, 'secrets.json'), 'utf8'));
        };
        write('settings.json', { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'tabby' } });
        write('secrets.json', { api_key_tabby: key('tabby'), api_key_mancer: key('mancer') });
        expect(run()).toEqual({
            api_key_custom: key('tabby'),
            api_key_tabby: key('tabby'),
            api_key_mancer: key('mancer'),
        });
        expect(run()).toEqual({
            api_key_custom: key('tabby'),
            api_key_tabby: key('tabby'),
            api_key_mancer: key('mancer'),
        });
        write('settings.json', { main_api: 'openai' });
        expect(run()).toEqual({ api_key_custom: key('tabby') });
    });

    test('gives KoboldAI Classic users the KoboldCpp key', () => {
        const result = runCleanUp(
            { main_api: 'kobold' },
            { api_key_koboldcpp: key('kobold'), api_key_custom: key('custom') },
        );
        expect(result.api_key_custom).toEqual([{ ...key('custom')[0], active: false }, ...key('kobold')]);
    });

    test('keeps a key that captioning or Vector Storage still use', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'koboldcpp' } },
            { api_key_koboldcpp: key('kobold') },
        );
        expect(result).toEqual({ api_key_custom: key('kobold'), api_key_koboldcpp: key('kobold') });
    });

    test('makes a saved Custom key inactive, so it is not sent to the Text Completion server', () => {
        const result = runCleanUp(
            { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'ollama' } },
            { api_key_custom: key('custom') },
        );
        expect(result.api_key_custom).toEqual([{ ...key('custom')[0], active: false }]);
    });

    test('copies the key each Text Completion profile uses, as an inactive Custom key with the same ID', () => {
        const tabbyKeys = [...key('tabby'), { id: 'id-tabby-2', value: 'tabby-2', label: 'tabby-2', active: false }];
        const settings = {
            main_api: 'openai',
            extension_settings: {
                connectionManager: {
                    profiles: [
                        { id: 'p1', mode: 'tc', api: 'tabby', 'secret-id': 'id-tabby-2' },
                        { id: 'p2', mode: 'tc', api: 'kcpp' },
                    ],
                },
            },
        };
        const result = runCleanUp(settings, { api_key_tabby: tabbyKeys, api_key_koboldcpp: key('kobold') });
        expect(result.api_key_custom).toEqual([
            { ...tabbyKeys[1], active: false },
            { ...key('kobold')[0], active: false },
        ]);
        expect(settings.extension_settings.connectionManager.profiles.map((p) => p['secret-id'])).toEqual([
            'id-tabby-2',
            'id-kobold',
        ]);
    });

    test('copies nothing when Chat Completion was already selected', () => {
        const result = runCleanUp(
            { main_api: 'openai', textgenerationwebui_settings: { type: 'tabby' } },
            { api_key_tabby: key('tabby') },
        );
        expect(result).toEqual({});
    });
});
