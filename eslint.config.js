import js from '@eslint/js';
import parser from '@typescript-eslint/parser';
import { defineConfig } from 'eslint/config';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import { dotNotation, ignoredFiles, typedFetch } from './oxlint.config.ts';

export default defineConfig([
    {
        ignores: ['**/*.*', '!web/**/*.svelte', '!web/**/*.svelte.ts', ...ignoredFiles],
    },
    {
        rules: { 'dot-notation': dotNotation },
    },
    {
        files: ['web/**/*.svelte', 'web/**/*.svelte.ts'],
        extends: [js.configs.recommended, ...svelte.configs.recommended],
        languageOptions: { parserOptions: { parser }, globals: globals.browser },
        // TypeScript checks names in both the template and script.
        rules: {
            'no-undef': 'off',
            'no-unused-vars': 'off',
            'no-restricted-globals': typedFetch,
            'svelte/block-lang': ['error', { script: 'ts' }],
        },
    },
]);
