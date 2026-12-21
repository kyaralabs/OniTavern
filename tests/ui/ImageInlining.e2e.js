import { expect, openApp, test } from '../util/e2e-fixtures.js';

test('OpenAI and Azure image inlining excludes text-only variants of vision models', async ({ page }) => {
    await openApp(page);
    const results = await page.evaluate(async () => {
        const { oai_settings, isImageInliningSupported } = await import('/scripts/openai.js');
        const models = ['o1-mini', 'o3-mini', 'gpt-4-turbo-preview', 'o3-mini-2025-01-31', 'o1', 'o3', 'gpt-4-turbo'];
        return ['openai', 'azure_openai'].map((source) => {
            oai_settings.chat_completion_source = source;
            oai_settings.media_inlining = true;
            const supported = models.filter((model) => {
                oai_settings[`${source}_model`] = model;
                return isImageInliningSupported();
            });
            oai_settings.media_inlining = false;
            return { supported, disabled: isImageInliningSupported() };
        });
    });
    for (const result of results) {
        expect(result).toEqual({ supported: ['o1', 'o3', 'gpt-4-turbo'], disabled: false });
    }
});
