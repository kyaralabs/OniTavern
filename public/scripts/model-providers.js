import { getRequestHeaders } from '../script.js';
import { isMobile } from './RossAscends-mods.js';
import { t } from './i18n.js';

/**
 * List of OpenRouter providers.
 * @type {string[]}
 */
const OPENROUTER_PROVIDERS = [
    // Providers endpoint: https://openrouter.ai/api/v1/providers
    // The list should resemble the sidebar from https://openrouter.ai/models
    // Their docs no longer displays the list, which had "super dead" ones at top, thankfully gone from /v1/providers
    'AI21',
    'AionLabs',
    'AkashML',
    'Alibaba',
    'Amazon Bedrock',
    'Amazon Nova',
    'Ambient',
    'Ant Digital',
    'Anthropic',
    'Anyscale',
    'Arcee AI',
    'AssemblyAI',
    'AtlasCloud',
    'Avian',
    'Azure',
    'Baidu',
    'BaseTen',
    'Black Forest Labs',
    'Celeris',
    'Cerebras',
    'Chutes',
    'Cirrascale',
    'Clarifai',
    'Claude Platform on AWS',
    'Cloudflare',
    'Cohere',
    'Confidential AI',
    'CoreWeave',
    'Cosine',
    'Crucible',
    'Crusoe',
    'Darkbloom',
    'Databricks',
    'Decart',
    'Deepgram',
    'DeepInfra',
    'DeepSeek',
    'DekaLLM',
    'DigitalOcean',
    'Doubleword',
    'ElevenLabs',
    'FakeProvider',
    'Featherless',
    'Fireworks',
    'Fish Audio',
    'Friendli',
    'GMICloud',
    'Google',
    'Google AI Studio',
    'Groq',
    'HeyGen',
    'Hyperbolic',
    'Inception',
    'Inceptron',
    'Inferact vLLM',
    'InferenceNet',
    'Infermatic',
    'Inflection',
    'Inworld',
    'Io Net',
    'Ionstream',
    'Juice',
    'Krea',
    'KT',
    'LangChain',
    'Liquid',
    'Makora',
    'Mancer 2',
    'Mara',
    'Meta',
    'Minimax',
    'Mistral',
    'Modal',
    'ModelRun',
    'Modular',
    'Moonshot AI',
    'Morph',
    'Near AI',
    'Nebius',
    'Nex AGI',
    'NextBit',
    'Novita',
    'Nscale',
    'Nvidia',
    'Ollama',
    'OpenAI',
    'OpenInference',
    'Ornn',
    'Parallel',
    'Parasail',
    'Pareto Inference',
    'ParetoAlpha',
    'Particle AI',
    'Pearl Research',
    'Perceptron',
    'Perplexity',
    'Phala',
    'Poolside',
    'PrimaLabs',
    'PrimeIntellect',
    'Quiver',
    'Recraft',
    'Recursive',
    'Reflection',
    'Reka',
    'Relace',
    'Respan',
    'River',
    'Runway',
    'Sail Research',
    'Sakana AI',
    'SambaNova',
    'ScaleDown',
    'Seed',
    'SiliconFlow',
    'Sourceful',
    'Speechify',
    'Stealth',
    'StepFun',
    'StreamLake',
    'Subquadratic',
    'Switchpoint',
    'Tencent',
    'Tenstorrent',
    'Thinking Machines',
    'Tinfoil',
    'Together',
    'TypeSafe',
    'Unbiased',
    'Upstage',
    'Venice',
    'VoyageAI by MongoDB',
    'Wafer',
    'xAI',
    'Xiaomi',
    'Z.AI',
];

// Provider IDs and display names from /api/models/providers.
const NANOGPT_PROVIDERS = [
    ['aionlabs', 'Aion'],
    ['aoru', 'Aoru AI'],
    ['akash', 'Akash'],
    ['alibaba', 'Alibaba'],
    ['ambient', 'Ambient'],
    ['anthropic', 'Anthropic'],
    ['arliai', 'ArliAI'],
    ['aster', 'Aster'],
    ['aster-fast', 'Aster Fast'],
    ['atlascloud', 'AtlasCloud'],
    ['azure', 'Azure'],
    ['awsbedrock', 'Amazon Bedrock'],
    ['baidu', 'Baidu'],
    ['baseten', 'BaseTen'],
    ['cerebras', 'Cerebras'],
    ['chutes', 'Chutes'],
    ['cloudflare', 'Cloudflare'],
    ['coreweave', 'CoreWeave'],
    ['crusoe', 'Crusoe'],
    ['decart', 'Decart'],
    ['dekallm', 'DekaLLM'],
    ['deepinfra', 'DeepInfra'],
    ['deepinfra-flex', 'DeepInfra Flex'],
    ['deepseek', 'DeepSeek'],
    ['darkbloom', 'Darkbloom'],
    ['engy', 'EngyAI'],
    ['fireworks', 'Fireworks'],
    ['fireworks-fast', 'Fireworks Fast'],
    ['friendli', 'Friendli'],
    ['gerra', 'Gerra'],
    ['ionos', 'IONOS'],
    ['gonkaai', 'Gonka24'],
    ['netra', 'Netra Runtime'],
    ['hyperfusion', 'Hyperfusion'],
    ['entrim', 'Entrim'],
    ['unrestricted', 'Unrestricted'],
    ['runanywhere', 'RunAnywhere (Wally)'],
    ['runanywhere-fast', 'RunAnywhere Fast (Wally)'],
    ['abliteratedllm', 'AbliteratedLLM'],
    ['pearl', 'Pearl Research (direct ZDR)'],
    ['creekside', 'Creekside Compute'],
    ['coralbricks', 'CoralBricks'],
    ['coralbricks-standard', 'CoralBricks Standard'],
    ['coralbricks-value', 'CoralBricks Value'],
    ['orcarouter', 'OrcaRouter'],
    ['autoloops', 'Autoloops'],
    ['gmicloud', 'GMICloud'],
    ['river', 'River'],
    ['nex-agi', 'Nex AGI'],
    ['anyscale', 'AnyScale'],
    ['confidential-ai', 'Confidential AI'],
    ['cohere', 'Cohere'],
    ['makora', 'Makora'],
    ['pearl-research', 'Pearl Research'],
    ['inferact', 'Inferact'],
    ['kt', 'KT'],
    ['aptos', 'Aptos Labs'],
    ['arnict', 'Arnict'],
    ['kitani', 'Kitani'],
    ['lucidity', 'Lucidity'],
    ['sable', 'Sable'],
    ['publicai', 'Public AI'],
    ['munito', 'Munito'],
    ['discretestack', 'DiscreteStack'],
    ['mango', 'Mango Inference'],
    ['asari', 'Asari AI'],
    ['asari-flex', 'Asari AI Flex'],
    ['cambrian', 'Cambrian'],
    ['valfather', 'Valfather'],
    ['qufas', 'Qufas AI'],
    ['fiftyx', '50X'],
    ['primaera', 'Prima Era'],
    ['inworld', 'Inworld'],
    ['routerhub', 'RouterHub'],
    ['minima', 'Minima'],
    ['openscale', 'OpenScale'],
    ['empiriolabs', 'EmpirioLabs AI'],
    ['heabsy', 'Heabsy'],
    ['scx', 'SCX (Global)'],
    ['scx-eu', 'SCX (EU only)'],
    ['scx-fast', 'SCX Fast'],
    ['google', 'Google Vertex'],
    ['googlenative', 'Google AI Studio'],
    ['greenference', 'Greenference'],
    ['groq', 'Groq'],
    ['hyperbolic', 'Hyperbolic'],
    ['ionet', 'io.net'],
    ['inceptron', 'Inceptron'],
    ['inference-net', 'InferenceNet'],
    ['mancer', 'Mancer'],
    ['mara', 'Mara'],
    ['meganova', 'MegaNova'],
    ['meta', 'Meta'],
    ['mixlayer', 'Mixlayer'],
    ['minimax', 'MiniMax'],
    ['mistral', 'Mistral'],
    ['modal', 'Modal'],
    ['modal-fast', 'Modal Fast'],
    ['modelrun', 'ModelRun'],
    ['moonshot', 'Moonshot'],
    ['morph', 'Morph'],
    ['morph-fast', 'Morph Fast'],
    ['ncompass', 'NCompass'],
    ['nebius', 'Nebius'],
    ['neuralwatt', 'NeuralWatt'],
    ['neuralwatt-fast', 'NeuralWatt Fast'],
    ['neuralwatt-flex', 'NeuralWatt Flex'],
    ['tensorix', 'TensorX'],
    ['nextbit', 'NextBit'],
    ['novita', 'Novita'],
    ['openai', 'OpenAI'],
    ['ollama', 'Ollama'],
    ['particle', 'Particle AI'],
    ['parasail', 'Parasail'],
    ['parasail-fast', 'Parasail Fast'],
    ['pareto', 'Pareto Inference'],
    ['ormiston', 'Ormiston Special Computing'],
    ['astorias', 'Astorias'],
    ['tokenwatt', 'TokenWatt'],
    ['phala', 'Phala'],
    ['plubo', 'Plubo AI'],
    ['primalabs', 'PrimaLabs'],
    ['primeintellect', 'PrimeIntellect'],
    ['pokee', 'Pokee'],
    ['abliteration', 'Abliteration.ai'],
    ['redpill', 'Redpill'],
    ['reka', 'Reka'],
    ['relace', 'Relace'],
    ['runware', 'Runware'],
    ['sailresearch-asap', 'Sail Research (ASAP)'],
    ['sailresearch-priority', 'Sail Research (Priority)'],
    ['sailresearch-standard', 'Sail Research (Standard)'],
    ['nodecode', 'Nodecode'],
    ['lyber', 'Lyber'],
    ['sambanova', 'SambaNova'],
    ['sambanova-high-throughput', 'SambaNova (High Throughput)'],
    ['siliconflow', 'SiliconFlow'],
    ['streamlake', 'StreamLake'],
    ['tencent', 'Tencent Cloud'],
    ['tinfoil', 'Tinfoil'],
    ['together', 'Together'],
    ['uomi', 'Uomi'],
    ['venice', 'Venice'],
    ['wandb', 'Weights & Biases'],
    ['wafer', 'Wafer'],
    ['wafer-us', 'Wafer US'],
    ['xai', 'SpaceXAI'],
    ['xiaomi', 'Xiaomi'],
    ['zai', 'Z.AI'],
    ['zenmux', 'ZenMux'],
];

const OPENROUTER_PROVIDER_WARNING_SELECTORS = {
    '#openrouter_providers_chat': {
        fallbackSelector: '#openrouter_allow_fallbacks',
        warningSelector: '#openrouter_provider_warning_chat',
    },
};

export function updateOpenRouterProvidersWarning(providersSelector) {
    const $providers = $(providersSelector);

    const warningSelectors = OPENROUTER_PROVIDER_WARNING_SELECTORS[providersSelector];

    if ($providers.length === 0 || !warningSelectors) {
        return;
    }

    const $fallback = $(warningSelectors.fallbackSelector);
    const $warning = $(warningSelectors.warningSelector);

    const allowFallback = !!$fallback.prop('checked');
    const selectedCount = $providers.find('option:selected').length;
    const applicableSelectedCount = $providers.find('option:selected:not(:disabled)').length;
    const showWarning = !allowFallback && selectedCount > 0 && applicableSelectedCount === 0;

    $warning.toggleClass('displayNone', !showWarning);
}

export async function syncOpenRouterProvidersForModel(modelId, providersSelector) {
    const $providers = $(providersSelector);

    const refreshWarningState = () => {
        updateOpenRouterProvidersWarning(providersSelector);
    };

    if (!modelId || !modelId.includes('/')) {
        $providers.find('option').prop('disabled', false);
        $providers.trigger('change.select2');
        refreshWarningState();
        return;
    }

    try {
        const response = await fetch('/api/openrouter/models/providers', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ model: modelId }),
        });

        if (!response.ok) {
            refreshWarningState();
            return;
        }

        const providerNames = await response.json();

        if (!Array.isArray(providerNames) || providerNames.length === 0) {
            $providers.find('option').prop('disabled', false);
            $providers.trigger('change.select2');
            refreshWarningState();
            return;
        }

        $providers.find('option').each(function () {
            const isAvailable = providerNames.includes($(this).val());
            $(this).prop('disabled', !isAvailable);
        });

        $providers.trigger('change.select2');
        refreshWarningState();
    } catch (error) {
        console.error('Failed to fetch OpenRouter providers for model', error);
        refreshWarningState();
    }
}

export async function syncNanoGptProvidersForModel(modelId, providersSelector) {
    const $providers = $(providersSelector);

    const refreshWarningState = () => {
        updateNanoGptProvidersWarning(providersSelector);
    };

    if (!modelId) {
        $providers.find('option').prop('disabled', false);
        $providers.trigger('change.select2');
        refreshWarningState();
        return;
    }

    try {
        const response = await fetch('/api/nanogpt/models/providers', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ model: modelId }),
        });

        if (!response.ok) {
            refreshWarningState();
            return;
        }

        const data = await response.json();
        const providerIds = Array.isArray(data?.providers) ? data.providers : [];

        if (!data?.supportsProviderSelection || providerIds.length === 0) {
            $providers.find('option').each(function () {
                $(this).prop('disabled', Boolean($(this).val()));
            });
            $providers.trigger('change').trigger('change.select2');
            refreshWarningState();
            return;
        }

        $providers.find('option').each(function () {
            const value = $(this).val();
            const isAvailable = !value || providerIds.includes(value);
            $(this).prop('disabled', !isAvailable);
        });

        $providers.trigger('change.select2');
        refreshWarningState();
    } catch (error) {
        console.error('Failed to fetch NanoGPT providers for model', error);
        refreshWarningState();
    }
}

export function updateNanoGptProvidersWarning(providersSelector) {
    const $providers = $(providersSelector);

    if ($providers.length === 0) {
        return;
    }

    const selectedCount = $providers.find('option:selected').length;
    const applicableSelectedCount = $providers.find('option:selected:not(:disabled)').length;
    const showWarning = selectedCount > 0 && applicableSelectedCount === 0;

    $('#nanogpt_provider_warning').toggleClass('displayNone', !showWarning);
}

/**
 * Fills the OpenRouter and NanoGPT provider selects and sets up their dropdowns.
 */
export function initModelProviderSelects() {
    const providersSelect = $('.openrouter_providers');
    for (const provider of OPENROUTER_PROVIDERS) {
        providersSelect.append(
            $('<option>', {
                value: provider,
                text: provider,
            }),
        );
    }

    const nanoGptProvidersSelect = $('#nanogpt_provider');
    for (const [id, label] of NANOGPT_PROVIDERS) {
        nanoGptProvidersSelect.append(new Option(label, id));
    }

    if (isMobile()) {
        return;
    }

    $('.openrouter_quantizations').select2({
        closeOnSelect: false,
        placeholder: t`Select quantizations. No selection = all quantizations.`,
        searchInputCssClass: 'text_pole',
        searchInputPlaceholder: t`Search quantizations...`,
        width: '100%',
    });
    providersSelect.select2({
        sorter: (data) => data.sort((a, b) => a.text.localeCompare(b.text)),
        placeholder: t`Select providers. No selection = all providers.`,
        searchInputPlaceholder: t`Search providers...`,
        searchInputCssClass: 'text_pole',
        width: '100%',
        closeOnSelect: false,
    });
    nanoGptProvidersSelect.select2({
        sorter: (data) => data.sort((a, b) => a.text.localeCompare(b.text)),
        placeholder: t`Select providers. No selection = all providers.`,
        searchInputPlaceholder: t`Search providers...`,
        searchInputCssClass: 'text_pole',
        width: '100%',
        allowClear: true,
    });
}
