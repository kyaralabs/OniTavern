import { getConfigValue } from '../../util.ts';

export const OPENAI = 'https://api.openai.com/v1';
export const CLAUDE = 'https://api.anthropic.com/v1';
export const MISTRAL = 'https://api.mistral.ai/v1';
export const COHERE_V1 = 'https://api.cohere.ai/v1';
export const COHERE_V2 = 'https://api.cohere.ai/v2';
export const PERPLEXITY = 'https://api.perplexity.ai';
export const GROQ = 'https://api.groq.com/openai/v1';
export const MAKERSUITE = 'https://generativelanguage.googleapis.com';
export const VERTEX_AI = 'https://us-central1-aiplatform.googleapis.com';
export const AI21 = 'https://api.ai21.com/studio/v1';
export const CHUTES = 'https://llm.chutes.ai/v1';
export const ELECTRONHUB = 'https://api.electronhub.ai/v1';
export function nanoGptUrl(path = '/v1') {
    const host = getConfigValue('nanogpt.useDirectApi', false, 'boolean') ? 'api.nano-gpt.com' : 'nano-gpt.com';
    return `https://${host}/api${path}`;
}
export const DEEPSEEK = 'https://api.deepseek.com/beta';
export const XAI = 'https://api.x.ai/v1';
export const AIMLAPI = 'https://api.aimlapi.com/v1';
export const POLLINATIONS = 'https://gen.pollinations.ai/v1';
export const POLLINATIONS_ANON = 'https://text.pollinations.ai/v1';
export const MOONSHOT = 'https://api.moonshot.ai/v1';
export const FIREWORKS = 'https://api.fireworks.ai/inference/v1';
export const COMETAPI = 'https://api.cometapi.com/v1';
export const ZAI_COMMON = 'https://api.z.ai/api/paas/v4';
export const ZAI_CODING = 'https://api.z.ai/api/coding/paas/v4';
export const SILICONFLOW = 'https://api.siliconflow.com/v1';
export const SILICONFLOW_CN = 'https://api.siliconflow.cn/v1';
export const MINIMAX = 'https://api.minimax.io/v1';
export const MINIMAX_CN = 'https://api.minimaxi.com/v1';
export const OPENROUTER = 'https://openrouter.ai/api/v1';
export const WORKERS_AI = 'https://api.cloudflare.com/client/v4/accounts';
