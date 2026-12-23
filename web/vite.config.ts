import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';
import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ command, isPreview }) => ({
    base: command === 'build' || isPreview ? '/_app/ui/' : '/',
    plugins: [svelte({ configFile: false }), tailwindcss()],
    // Let the Svelte plugin compile new icons without re-optimizing during a browser test.
    optimizeDeps: { include: ['zod/mini', 'sanitize-filename'], exclude: ['@lucide/svelte'] },
    build: {
        outDir: '../dist/web',
        emptyOutDir: true,
    },
    test: {
        include: ['src/**/*.test.ts'],
        unstubGlobals: true,
        browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
        },
    },
}));
