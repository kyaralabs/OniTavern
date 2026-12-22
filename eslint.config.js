import js from '@eslint/js';
import parser from '@typescript-eslint/parser';
import { defineConfig } from 'eslint/config';
import jsdoc from 'eslint-plugin-jsdoc';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import { dotNotation, ignoredFiles, jsRules, typedFetch } from './oxlint.config.ts';

export default defineConfig([
    {
        ignores: [
            '**/*.*',
            '!public/**/*.js',
            '!web/**/*.svelte',
            '!web/**/*.svelte.ts',
            ...ignoredFiles,
            'public/lib/**',
            'public/scripts/extensions/third-party/**',
            'public/scripts/extensions/quick-reply/lib/**',
        ],
    },
    {
        rules: { 'dot-notation': dotNotation },
    },
    {
        // The legacy browser imports names used only in JSDoc types. Mark them before no-unused-vars runs.
        files: ['public/**/*.js'],
        plugins: { jsdoc },
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.jquery,
                ePub: 'readonly',
                toastr: 'readonly',
                SillyTavern: 'readonly',
            },
        },
        rules: {
            'jsdoc/no-undefined-types': ['warn', { disableReporting: true, markVariablesAsUsed: true }],
            ...js.configs.recommended.rules,
            ...jsRules,
        },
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
