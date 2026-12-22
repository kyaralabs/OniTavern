import js from '@eslint/js';
import parser from '@typescript-eslint/parser';
import { defineConfig } from 'eslint/config';
import jsdoc from 'eslint-plugin-jsdoc';
import playwright from 'eslint-plugin-playwright';
import globals from 'globals';
import { ignoredFiles, jsRules } from './oxlint.config.ts';

export default defineConfig([
    {
        ignores: [
            ...ignoredFiles,
            'public/lib/**',
            'public/scripts/extensions/third-party/**',
            'public/scripts/extensions/quick-reply/lib/**',
        ],
    },
    {
        // Oxlint's dot-notation requires an extra type-aware backend.
        rules: { 'dot-notation': ['error', { allowPattern: '[A-Z]\\w*$' }] },
    },
    {
        files: ['*.ts', 'src/**/*.ts', 'scripts/**/*.ts'],
        languageOptions: { parser },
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
        files: ['tests/**/*.e2e.js'],
        ...playwright.configs['flat/recommended'],
    },
]);
