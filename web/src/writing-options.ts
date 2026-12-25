import { modelSetting, needsModelStatus, type ProviderModel } from '#shared/chat-completion-models.js';
import { migrateChatCompletionSettings } from '#shared/chat-completion-presets.js';
import {
    default_settings as defaults,
    getReasoningEffort,
    modelControls,
    POLLINATIONS_ENDPOINT,
} from '#shared/generation-parameters.js';
import {
    contextSliderMaximum,
    isAudioInliningSupported,
    isImageInliningSupported,
    isVideoInliningSupported,
} from '#shared/model-limits.js';
import {
    GEMINI_4_MODELS,
    GEMINI_FLASH_NO_SAMPLING,
    OPENAI_FIXED_REASONING_EFFORT,
    OPENAI_REASONING_EFFORT_MODELS,
    OPENAI_VERBOSITY_MODELS,
} from '#shared/model-capabilities.js';
import type { ProviderDraft } from './providers.ts';

export const writingRanges = {
    openai_max_context: ['Context size', 512, 2000000, 1],
    tool_call_recurse_limit: ['Tool rounds per reply', 1, 50, 1],
    n: ['Swipes per generation', 1, Number.MAX_SAFE_INTEGER, 1],
    freq_pen_openai: ['Frequency penalty', -2, 2, 0.01],
    pres_pen_openai: ['Presence penalty', -2, 2, 0.01],
    repetition_penalty_openai: ['Repetition penalty', 1, 2, 0.01],
    top_p_openai: ['Top P', 0, 1, 0.01],
    top_k_openai: ['Top K', 0, 500, 1],
    min_p_openai: ['Min P', 0, 1, 0.001],
    top_a_openai: ['Top A', 0, 1, 0.001],
    seed: ['Seed', -1, 2147483647, 1],
} as const;

const numericKeys = Object.keys(writingRanges) as (keyof typeof writingRanges)[];
const keys = [
    ...numericKeys,
    'max_context_unlocked',
    'openrouter_middleout',
    'enable_web_search',
    'function_calling',
    'tool_reasoning_mode',
    'media_inlining',
    'inline_image_quality',
    'show_thoughts',
    'reasoning_effort',
    'verbosity',
    'assistant_prefill',
    'assistant_impersonation',
    'names_behavior',
    'continue_postfix',
    'continue_prefill',
    'use_sysprompt',
    'squash_system_messages',
] as const;

export function writingOptions(saved: Record<string, unknown>) {
    const values = { ...saved };
    migrateChatCompletionSettings(values);
    return Object.fromEntries(
        keys.map((key) => {
            const fallback = defaults[key];
            const value = values[key];
            if (typeof fallback === 'number' && typeof value === 'string' && value.trim()) {
                return [key, Number.isFinite(Number(value)) ? Number(value) : fallback];
            }
            return [key, typeof value === typeof fallback ? value : fallback];
        }),
    ) as Pick<typeof defaults, (typeof keys)[number]>;
}

type Writing = ReturnType<typeof writingOptions>;

export function writingProblem(options: Writing, original?: Writing): string {
    for (const key of numericKeys) {
        const value = options[key];
        if (original && original[key] === value) continue;
        const [label, min, max, step] = writingRanges[key];
        if (!Number.isFinite(value) || value < min || value > max || (step === 1 && !Number.isInteger(value))) {
            if (key === 'n') return 'Enter a whole number of swipes, at least 1.';
            return `${label} must be ${step === 1 ? 'a whole number ' : ''}between ${min} and ${max}.`;
        }
    }
    return '';
}

function promptCost(draft: ProviderDraft, context: number, pricing: ProviderModel['pricing']) {
    if (!['openrouter', 'electronhub', 'chutes'].includes(draft.source)) return '';
    const router = draft.source === 'openrouter';
    const input = Number(router ? pricing?.prompt : pricing?.input) / (router ? 1 : 1000000);
    const output = Number(router ? pricing?.completion : pricing?.output) / (router ? 1 : 1000000);
    const total = Math.max(0, context - draft.limit) * input + draft.limit * output;
    const amount =
        input >= 0 && output >= 0 && Number.isFinite(total) ? '$' + total.toFixed(router ? 3 : 4) : 'Unknown';
    return amount + (router && draft.writing.enable_web_search ? ' + $0.02 for search' : '');
}

export function writingControls(draft: ProviderDraft, models: ProviderModel[] | null) {
    const { source, model, writing } = draft;
    const list = models ?? [];
    const info = list.find((entry) => entry.id === model);
    // Test the model's capabilities independently of whether inline media is currently on.
    const settings = {
        ...defaults,
        reasoning_effort: writing.reasoning_effort,
        show_thoughts: writing.show_thoughts,
        chat_completion_source: source,
        [modelSetting(source)]: model,
        media_inlining: true,
    };
    const controls = modelControls(source, model, getReasoningEffort(settings, model, list));
    const images = isImageInliningSupported(settings, list);
    const context =
        !models && needsModelStatus(source, model)
            ? undefined
            : contextSliderMaximum(source, model, info, writing, list);
    const google = source === 'makersuite' || source === 'vertexai';
    const claude = source === 'claude';
    const googleSystem = google && !model.includes('gemma-3');
    const gemini4 = GEMINI_4_MODELS.test(model);
    const thinking = claude
        ? controls.fixedClaude || /^claude-(3-7|opus-4|sonnet-4|haiku-4-5)/.test(model)
        : google &&
          (gemini4 ||
              (/^gemini-2\.5-(flash|pro)/.test(model) && !/-image(-preview)?$/.test(model)) ||
              /^gemini-3[.\d]*-(flash|pro)/.test(model));
    const noSampling =
        controls.fixedClaude ||
        (claude && /^claude-opus-4-[78]/.test(model)) ||
        (google && (gemini4 || GEMINI_FLASH_NO_SAMPLING.test(model)));
    const noPrefill = noSampling || /^claude-(opus|sonnet)-4-6/.test(model);
    const router = source === 'openrouter';
    const topA = router || source === 'nanogpt';
    const minP = topA || source === 'chutes';
    const openAI = ['openai', 'azure_openai', 'custom'].includes(source);
    const effort =
        thinking ||
        (openAI && OPENAI_REASONING_EFFORT_MODELS.includes(model) && !OPENAI_FIXED_REASONING_EFFORT[model]) ||
        (source === 'custom' && /^koboldcpp\/.+/.test(model)) ||
        (source === 'xai' && model.includes('grok-3-mini')) ||
        (source === 'deepseek' && writing.show_thoughts) ||
        (source === 'pollinations' && draft.options.pollinations_endpoint !== POLLINATIONS_ENDPOINT.ANONYMOUS) ||
        (source === 'electronhub' && !!info?.metadata?.supported_reasoning_efforts?.length) ||
        ['openrouter', 'aimlapi', 'perplexity', 'chutes', 'nanogpt', 'fireworks'].includes(source);
    return {
        ...controls,
        context,
        cost: promptCost(draft, Math.min(writing.openai_max_context, context ?? Infinity), info?.pricing),
        unlock: !['custom', 'minimax'].includes(source),
        swipes:
            (openAI || ['xai', 'aimlapi', 'moonshot'].includes(source)) &&
            !(controls.oSeries && model.startsWith('o1')),
        temperature: controls.temperature && !noSampling,
        penalties:
            !google &&
            !claude &&
            !['ai21', 'minimax', 'zai'].includes(source) &&
            !controls.kimi &&
            !controls.oSeries &&
            !controls.fixedClaude &&
            !(controls.gpt5 && !model.includes('gpt-5-chat-latest')) &&
            !(source === 'xai' && /grok-(3-mini|4|code)/.test(model)),
        topK:
            !noSampling &&
            (google || claude || minP || ['cohere', 'perplexity', 'electronhub', 'workers_ai'].includes(source)),
        topA,
        minP,
        repetition: minP || source === 'workers_ai',
        seed:
            openAI ||
            google ||
            minP ||
            ['mistralai', 'cohere', 'groq', 'electronhub', 'xai', 'pollinations', 'aimlapi', 'workers_ai'].includes(
                source,
            ),
        tools: source !== 'perplexity',
        search:
            (claude && (thinking || /^claude-3-5/.test(model))) ||
            (googleSystem && !/learnlm|^gemini-2\.0-flash-lite|^gemini-robotics-er-1\.5-preview$/.test(model)) ||
            ['openrouter', 'electronhub', 'nanogpt'].includes(source),
        media: !!(images || isAudioInliningSupported(settings, list) || isVideoInliningSupported(settings, list)),
        quality: !!images && !claude && source !== 'deepseek',
        thoughts:
            thinking ||
            (!google &&
                !claude &&
                !['openai', 'azure_openai', 'ai21', 'cohere', 'groq', 'minimax', 'perplexity'].includes(source)),
        effort: effort && (claude || !controls.fixedClaude),
        verbosity:
            router ||
            (claude && (noPrefill || /^claude-opus-4-5/.test(model))) ||
            ((source === 'openai' || source === 'custom') && OPENAI_VERBOSITY_MODELS.test(model)),
        prefill: claude && !noPrefill,
        system: claude || googleSystem,
    };
}
