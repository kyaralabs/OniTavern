/**
 * The reference server: a checkout of the commit named in `reference.json`, with its own dependencies. The contract
 * tests start it next to the server of the working tree and compare what the two answer.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { CACHE_ROOT, REPO_ROOT } from '../../util/test-server.js';

/** @type {{ commit: string }} */
const { commit } = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'reference.json'), 'utf8'));

const REFERENCES_ROOT = path.join(CACHE_ROOT, 'reference');

/** Where the checkout of the reference commit is, once {@link prepareReference} has run. */
export const REFERENCE_DIRECTORY = path.join(
    REFERENCES_ROOT,
    commit + '-without-translate-moving-ui-speech-tokenizers-legacy-macros-model-defaults',
);

/**
 * Makes the checkout of the reference commit and installs its dependencies, unless that is done already.
 * Vitest calls this once before the contract tests, as their global setup.
 */
export default function prepareReference() {
    installReference();
    // Exercise both static file handlers on the same inputs, including on a warm checkout.
    for (const file of [
        'public/index.html',
        'public/login.html',
        'public/lib.js',
        'public/script.js',
        'public/locales/fr-fr.json',
    ]) {
        fs.copyFileSync(path.join(REPO_ROOT, file), path.join(REFERENCE_DIRECTORY, file));
    }
}

function installReference() {
    const installed = path.join(REFERENCE_DIRECTORY, '.installed');
    if (fs.existsSync(installed)) {
        return;
    }

    /** @type {(args: string[], stdio?: import('node:child_process').StdioOptions) => Buffer} */
    const git = (args, stdio = ['ignore', 'pipe', 'inherit']) =>
        execFileSync('git', args, { cwd: REPO_ROOT, stdio, maxBuffer: 1024 ** 3 });
    try {
        git(['cat-file', '-e', `${commit}^{commit}`], 'ignore');
    } catch {
        // A shallow clone, as CI makes, does not hold the commit.
        git(['fetch', '--depth', '1', 'origin', commit], 'inherit');
    }

    // Checkouts of earlier reference commits are of no use any more.
    fs.rmSync(REFERENCES_ROOT, { recursive: true, force: true });
    fs.mkdirSync(REFERENCE_DIRECTORY, { recursive: true });
    execFileSync('tar', ['-x', '-C', REFERENCE_DIRECTORY], { input: git(['archive', '--format=tar', commit]) });
    // Only the server is wanted. Its tests would be found and run by the test runners of the working tree.
    fs.rmSync(path.join(REFERENCE_DIRECTORY, 'tests'), { recursive: true });
    execFileSync('npm', ['ci', '--omit=dev', '--no-audit', '--no-fund'], {
        cwd: REFERENCE_DIRECTORY,
        stdio: 'inherit',
        shell: process.platform === 'win32',
    });
    // Remove just the retired defaults from the pinned inputs. Keep all other defaults under comparison.
    removeDefault(
        'default/content/settings.json',
        `        "openai_model": "gpt-4-turbo",
        "claude_model": "claude-sonnet-5",
`,
    );
    removeDefault('default/content/settings.json', '        "experimental_macro_engine": true,\n');
    removeDefault('default/content/settings.json', ',\n                    "2": true'); // REPLACE_GETVAR
    removeDefault(
        'default/config.yaml',
        `# -- DEEPL TRANSLATION CONFIGURATION --
deepl:
  # Available options: default, more, less, prefer_more, prefer_less
  formality: default
`,
    );
    removeDefault(
        'default/content/settings.json',
        `        "translate": {
            "target_language": "en",
            "internal_language": "en",
            "provider": "google",
            "auto_mode": "none"
        },
`,
    );
    removeDefault(
        'default/content/settings.json',
        `        "speech_recognition": {
            "currentProvider": "None",
            "messageMode": "append",
            "messageMappingText": "",
            "messageMapping": [],
            "messageMappingEnabled": false,
            "None": {}
        },
`,
    );
    removeDefault(
        'default/content/settings.json',
        `        "movingUI": false,
        "movingUIState": {},
        "movingUIPreset": "Default",
`,
    );
    removeDefault(
        'default/content/index.json',
        `    {
        "filename": "presets/moving-ui/Default.json",
        "type": "moving_ui"
    },
`,
    );
    removeDefault(
        'default/config.yaml',
        `# Additional model tokenizers can be downloaded on demand.
# Disabling will fallback to another locally available tokenizer.
enableDownloadableTokenizers: true
`,
    );
    removeDefault(
        'default/content/settings.json',
        `        "token_padding": 64,
`,
    );
    removeDefault(
        'default/content/settings.json',
        `        "bias_preset_selected": "Default (none)",
        "bias_presets": {
            "Default (none)": [],
            "Anti-bond": [
                {
                    "id": "22154f79-dd98-41bc-8e34-87015d6a0eaf",
                    "text": " bond",
                    "value": -50
                },
                {
                    "id": "8ad2d5c4-d8ef-49e4-bc5e-13e7f4690e0f",
                    "text": " future",
                    "value": -50
                },
                {
                    "id": "52a4b280-0956-4940-ac52-4111f83e4046",
                    "text": " bonding",
                    "value": -50
                },
                {
                    "id": "e63037c7-c9d1-4724-ab2d-7756008b433b",
                    "text": " connection",
                    "value": -25
                }
            ]
        },
`,
    );
    removeDefault(
        'default/content/presets/openai/Default.json',
        `    "bias_preset_selected": "Default (none)",
`,
    );
    const bundle = path.join(REFERENCE_DIRECTORY, 'src/lib-bundle.js');
    const original = fs.readFileSync(bundle, 'utf8');
    const anchor = "            platform: 'browser',";
    if (!original.includes(anchor)) throw new Error('Expected browser bundle configuration');
    fs.writeFileSync(
        bundle,
        original.replace(anchor, anchor + "\n            supported: { 'logical-assignment': false },"),
    );
    fs.writeFileSync(installed, '');
}

/** @param {string} file @param {string} block */
function removeDefault(file, block) {
    const target = path.join(REFERENCE_DIRECTORY, file);
    const original = fs.readFileSync(target, 'utf8');
    if (!original.includes(block)) throw new Error(`Expected retired defaults in ${file}. Has the reference moved?`);
    fs.writeFileSync(target, original.replace(block, ''));
}
