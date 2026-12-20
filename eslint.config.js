import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import jsdoc from 'eslint-plugin-jsdoc';
import playwright from 'eslint-plugin-playwright';
import vitest from '@vitest/eslint-plugin';
import globals from 'globals';

export default defineConfig([
    {
        ignores: [
            'public/lib/**',
            'public/scripts/extensions/third-party/**',
            'public/scripts/extensions/quick-reply/lib/**',
            'plugins/**',
            'backups/**',
            'data/**',
            'cache/**',
            'docker/**',
            'tests/.cache/**',
            '**/dist/**',
            '**/*.min.js',
        ],
    },
    {
        // Marks the names used only in JSDoc types as used. It must come before no-unused-vars,
        // or it marks the names in a @typedef that is not attached to code too late.
        files: ['**/*.js'],
        plugins: { jsdoc },
        rules: {
            'jsdoc/no-undefined-types': ['warn', { disableReporting: true, markVariablesAsUsed: true }],
        },
    },
    js.configs.recommended,
    {
        rules: {
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
            'no-control-regex': 'off',
            'no-constant-condition': ['error', { checkLoops: false }],
            'require-yield': 'off',
            'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
            'no-cond-assign': 'error',
            'no-unneeded-ternary': 'error',
            'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true }],
            'dot-notation': ['error', { allowPattern: '[A-Z]\\w*$' }],
            // These rules should eventually be enabled.
            'no-async-promise-executor': 'off',
            'no-inner-declarations': 'off',
        },
    },
    {
        // Server
        files: ['*.js', 'src/**/*.js', 'scripts/**/*.js'],
        languageOptions: { globals: globals.node },
    },
    {
        files: ['*.ts', 'src/**/*.ts', 'scripts/**/*.ts'],
        ignores: ['**/*.d.ts'],
        extends: [tseslint.configs.recommended],
        rules: {
            '@typescript-eslint/no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
            '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
            '@typescript-eslint/no-non-null-assertion': 'error',
        },
    },
    {
        // Browser. The other globals are scripts that index.html loads.
        files: ['public/**/*.js'],
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.jquery,
                ePub: 'readonly',
                toastr: 'readonly',
                SillyTavern: 'readonly',
            },
        },
    },
    {
        // Tests run in Node, and Playwright tests also run code in the page.
        files: ['tests/**/*.js'],
        languageOptions: {
            globals: {
                ...globals.node,
                ...globals.browser,
                ...globals.jquery,
                SillyTavern: 'readonly',
            },
        },
    },
    {
        files: ['tests/unit/**/*.js'],
        ...vitest.configs.recommended,
    },
    {
        files: ['tests/**/*.e2e.js'],
        ...playwright.configs['flat/recommended'],
    },
]);
