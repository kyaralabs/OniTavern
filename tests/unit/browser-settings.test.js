import { expect, test } from 'vitest';
import { readSettings, serializeSettings } from '../../public/scripts/browser-settings.js';

test('saving keeps unknown fields but does not restore deleted or migrated data', () => {
    const extra = { custom: [null, { name: '灯' }] };
    const settings = {
        main_api: 'openai',
        swipes: false,
        extra,
        oai_settings: { extra, bias_presets: {}, prompts: [{ identifier: 'old' }] },
        world_info_settings: { extra, world_info_depth: 8 },
        background: { extra, animation: true },
        extension_settings: { extra, translate: { auto_mode: 'both' } },
        tag_map: { old: ['tag'] },
    };
    const loaded = readSettings(
        {
            settings: JSON.stringify(settings),
            openai_settings: [JSON.stringify({ extra, bias_presets: {} })],
        },
        [],
    );
    expect(loaded.presets).toEqual([{ extra }]);
    expect(loaded.swipes).toBe(false);
    expect(loaded.changed).toBe(true);
    const saved = serializeSettings(loaded.settings, {
        oai_settings: { prompts: [] },
        world_info_settings: { world_info_depth: 0 },
        background: { animation: false },
        tag_map: {},
    });
    expect(saved).toEqual({
        main_api: 'openai',
        swipes: false,
        extra,
        oai_settings: { extra, prompts: [] },
        world_info_settings: { extra, world_info_depth: 0 },
        background: { extra, animation: false },
        extension_settings: { extra },
        tag_map: {},
    });
});

test('loading drops only Marketplace settings and remembered catalogue URLs, once', () => {
    const data = {
        settings: JSON.stringify({
            main_api: 'openai',
            extension_settings: { assets: {}, disabledExtensions: ['assets', 'third-party/assets'] },
            accountStorage: { Assets_SkipConfirm_123: 'true', Proxy_SkipConfirm_123: 'true' },
        }),
        openai_settings: [],
    };
    const { settings, changed } = readSettings(data, []);
    expect(changed).toBe(true);
    expect(settings.extension_settings).toEqual({ disabledExtensions: ['third-party/assets'] });
    expect(settings.accountStorage).toEqual({ Proxy_SkipConfirm_123: 'true' });
    expect(readSettings({ ...data, settings: JSON.stringify(settings) }, []).changed).toBe(false);
});

test('legacy flat fields migrate before the browser saves their nested replacements', () => {
    const settings = { main_api: 'openai', amount_gen: 320, openai_max_tokens: 200, world_info_depth: 3, custom: true };
    const loaded = readSettings({ settings: JSON.stringify(settings), openai_settings: [] }, []);
    expect(loaded.swipes).toBe(true);
    const saved = serializeSettings(loaded.settings, {
        oai_settings: { openai_max_tokens: loaded.chatCompletion.openai_max_tokens },
        world_info_settings: { world_info_depth: loaded.worldInfo.world_info_depth },
        background: {},
    });
    expect(saved).toEqual({
        main_api: 'openai',
        custom: true,
        oai_settings: { openai_max_tokens: 200 },
        world_info_settings: { world_info_depth: 3 },
        background: {},
    });
});
