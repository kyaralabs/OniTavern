import js from '@eslint/js';
import globals from 'globals';
import playwright from 'eslint-plugin-playwright';
import { defineConfig, type OxlintConfig } from 'oxlint';

// ESLint owns Svelte components and rune modules.
export const ignoredFiles = [
    'plugins/**',
    'backups/**',
    'data/**',
    'cache/**',
    'docker/**',
    'tests/.cache/**',
    '**/dist/**',
    '**/*.min.js',
    '**/*.d.ts',
];

const jsRules = {
    'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
    'no-control-regex': 'off',
    'no-constant-condition': ['error', { checkLoops: false }],
    'require-yield': 'off',
    'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
    'no-unneeded-ternary': 'error',
    'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true }],
    'no-async-promise-executor': 'off',
} satisfies OxlintConfig['rules'];

export const dotNotation = ['error', { allowPattern: '[A-Z]\\w*$' }] satisfies ['error', object];
export const typedFetch = [
    'error',
    {
        globals: [{ name: 'fetch', message: 'Use api() so the web interface checks the response schema.' }],
        checkGlobalObject: true,
    },
] satisfies ['error', object];

// no-undef skips TypeScript. Keep runtime page and server globals out of the shared engine.
function engineGlobals(...allowed: string[]) {
    const names = Object.keys({ ...globals.browser, ...globals.node });
    const restricted = names.filter(
        (name) => !Object.hasOwn(globals.builtin, name) && !['console', 'structuredClone', ...allowed].includes(name),
    );
    return { 'no-restricted-globals': ['error', { globals: restricted }] } satisfies OxlintConfig['rules'];
}

// Oxlint's parser already rejects duplicate parameters and legacy octal literals.
const recommended = { ...js.configs.recommended.rules };
delete recommended['no-dupe-args'];
delete recommended['no-octal'];

export default defineConfig({
    // Start from ESLint's recommended rules, including no-undef and no-useless-assignment.
    plugins: [],
    categories: { correctness: 'off' },
    options: { reportUnusedDisableDirectives: 'warn', respectEslintDisableDirectives: false },
    ignorePatterns: [...ignoredFiles, 'static/**', '**/*.svelte', '**/*.svelte.ts'],
    env: { builtin: true },
    jsPlugins: ['./scripts/dot-notation.js'],
    rules: { ...recommended, ...jsRules, 'legacy/dot-notation': dotNotation },
    overrides: [
        {
            files: ['./*.js', 'src/**/*.js', 'scripts/**/*.js'],
            env: { node: true },
        },
        {
            files: ['shared/engine/**/*.ts'],
            rules: engineGlobals(),
        },
        {
            files: ['shared/engine/request-compression.ts'],
            rules: engineGlobals(
                'AbortController',
                'AbortSignal',
                'Blob',
                'CompressionStream',
                'Headers',
                'Response',
                'clearTimeout',
                'setTimeout',
            ),
        },
        {
            files: ['shared/engine/sse-stream.ts'],
            rules: engineGlobals('MessageEvent', 'TextDecoderStream', 'TransformStream'),
        },
        {
            files: ['./*.ts', 'src/**/*.ts', 'scripts/**/*.ts', 'shared/**/*.ts', 'tests/**/*.ts', 'web/**/*.ts'],
            plugins: ['typescript'],
            rules: {
                // Checks already handled by TypeScript, as in typescript-eslint's recommended preset.
                'constructor-super': 'off',
                'getter-return': 'off',
                'no-class-assign': 'off',
                'no-const-assign': 'off',
                'no-dupe-class-members': 'off',
                'no-dupe-keys': 'off',
                'no-func-assign': 'off',
                'no-import-assign': 'off',
                'no-new-native-nonconstructor': 'off',
                'no-obj-calls': 'off',
                'no-redeclare': 'off',
                'no-setter-return': 'off',
                'no-this-before-super': 'off',
                'no-undef': 'off',
                'no-unreachable': 'off',
                'no-unsafe-negation': 'off',
                'no-with': 'off',
                'no-array-constructor': 'error',
                'no-var': 'error',
                'prefer-const': 'error',
                'prefer-rest-params': 'error',
                'prefer-spread': 'error',
                'typescript/ban-ts-comment': 'error',
                'typescript/no-duplicate-enum-values': 'error',
                'typescript/no-empty-object-type': 'error',
                'typescript/no-explicit-any': 'error',
                'typescript/no-extra-non-null-assertion': 'error',
                'typescript/no-misused-new': 'error',
                'typescript/no-namespace': 'error',
                'typescript/no-non-null-asserted-optional-chain': 'error',
                'typescript/no-non-null-assertion': 'error',
                'typescript/no-require-imports': 'error',
                'typescript/no-this-alias': 'error',
                'typescript/no-unnecessary-type-constraint': 'error',
                'typescript/no-unsafe-declaration-merging': 'error',
                'typescript/no-unsafe-function-type': 'error',
                'typescript/no-wrapper-object-types': 'error',
                'typescript/prefer-as-const': 'error',
                'typescript/prefer-namespace-keyword': 'error',
                'typescript/triple-slash-reference': 'error',
            },
        },
        {
            files: ['web/src/**/*.ts'],
            rules: { 'no-restricted-globals': typedFetch },
        },
        {
            files: ['web/src/api.ts'],
            rules: { 'no-restricted-globals': 'off' },
        },
        {
            files: ['tests/**/*.ts'],
            env: { node: true, browser: true },
        },
        {
            files: ['tests/unit/**/*.ts', 'tests/contract/**/*.contract.ts', 'web/**/*.test.ts'],
            plugins: ['vitest'],
            rules: {
                'vitest/expect-expect': 'error',
                'vitest/no-commented-out-tests': 'error',
                'vitest/no-conditional-expect': 'error',
                'vitest/no-disabled-tests': 'warn',
                'vitest/no-focused-tests': 'error',
                'vitest/no-identical-title': 'error',
                'vitest/no-import-node-test': 'error',
                'vitest/no-interpolation-in-snapshots': 'error',
                'vitest/no-mocks-import': 'error',
                'vitest/no-standalone-expect': 'error',
                'vitest/no-unneeded-async-expect-function': 'error',
                'vitest/prefer-called-exactly-once-with': 'error',
                'vitest/require-local-test-context-for-concurrent-snapshots': 'error',
                'vitest/valid-describe-callback': 'error',
                'vitest/valid-expect': 'error',
                'vitest/valid-expect-in-promise': 'error',
                'vitest/valid-title': 'error',
            },
        },
        {
            // Contract tests can assert inside a helper or on just one server. Some pass a path to expect as context.
            files: ['tests/contract/**/*.contract.ts'],
            plugins: ['vitest'],
            rules: {
                'vitest/expect-expect': 'off',
                'vitest/no-conditional-expect': 'off',
                'vitest/valid-expect': ['error', { maxArgs: 2 }],
            },
        },
        {
            files: ['tests/**/*.e2e.ts'],
            jsPlugins: ['eslint-plugin-playwright'],
            rules: playwright.configs['flat/recommended'].rules,
        },
    ],
});
