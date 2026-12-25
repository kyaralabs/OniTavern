import { toast } from 'svelte-sonner';
import { getChatCompletionModel } from '#shared/chat-completion-models.ts';
import { custom_prompt_post_processing_types as processing } from '#shared/generation-parameters.ts';
import { systemAvatar } from '#shared/slash-commands/messages.ts';
import { fields, string, type Fields } from './fields.ts';
import { parts } from './reasoning.ts';
import type { Solo } from './solo.ts';
import { invokeTool, toolDefinitions, toolDetails, type ToolRunner } from './tool-commands.ts';

type Completion = Pick<Solo, 'settings' | 'models'>;

// History and live tools use the same provider gate, even after the registering
// script has gone away. Some post-processing modes flatten all prior calls.
export function supportsTools({ settings, models }: Completion): boolean {
    const source = settings.chat_completion_source;
    if (!settings.function_calling || source === 'perplexity') return false;
    const { NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS } = processing;
    if (![NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS].includes(settings.custom_prompt_post_processing)) return false;
    const id = getChatCompletionModel(settings) ?? '';
    if (
        (source === 'openai' || source === 'azure_openai') &&
        (/^gpt-(?:6-astra|6\.1-(?:sol|terra))/.test(id) ||
            (/^gpt-6-(sol|luna)/.test(id) && settings.reasoning_effort !== 'min'))
    )
        return false;
    const model = models?.find((m) => m.id === id);
    if (!model) return true;
    switch (source) {
        case 'pollinations':
            return !!model.tools;
        case 'fireworks':
            return !!model.supports_tools;
        case 'openrouter':
            return !!model.supported_parameters?.includes('tools');
        case 'mistralai':
            return !!model.capabilities?.function_calling;
        case 'aimlapi':
            return !!model.features?.includes('openai/chat-completion.function');
        case 'chutes':
            return !!model.supported_features?.includes('tools');
        case 'electronhub':
            return !!model.metadata?.function_call;
        case 'workers_ai':
            return !!model.properties?.some((p) => p.property_id === 'function_calling' && p.value === 'true');
        default:
            return true;
    }
}

export function completionTools(solo: Completion, run?: ToolRunner) {
    const supported = supportsTools(solo);
    return {
        RECURSE_LIMIT: solo.settings.tool_call_recurse_limit,
        isToolCallingSupported: () => supported,
        canPerformToolCalls: (type: string) => supported && !['impersonate', 'quiet', 'continue'].includes(type),
        async registerFunctionToolsOpenAI(data: object) {
            if (!run) return;
            const tools = await toolDefinitions(run);
            if (tools.length) Object.assign(data, { tools, tool_choice: 'auto' });
        },
    };
}

// Streaming deltas have already been combined by the shared engine. Normalize
// only the first choice, retaining each provider's signature for the next turn.
export function toolCalls(response: unknown) {
    const data = fields(response);
    const choices = parts(data.choices);
    const choice = choices.find((c) => c.index === 0) ?? choices[0];
    const message = fields(choice?.message);
    let calls: Fields[];
    if (Array.isArray(response)) calls = parts(response[0]);
    else if (Array.isArray(fields(data.responseContent).parts)) {
        calls = parts(fields(data.responseContent).parts)
            .filter((p) => p.functionCall)
            .map((p) => ({ ...fields(p.functionCall), thoughtSignature: p.thoughtSignature }));
    } else if (Array.isArray(message.tool_calls)) calls = parts(message.tool_calls);
    else if (Array.isArray(data.content)) calls = parts(data.content).filter((c) => c.type === 'tool_use');
    else calls = [fields(data.message)];
    const cohere = calls[0]?.tool_calls;
    if (cohere) calls = Array.isArray(cohere) ? parts(cohere) : [fields(cohere)];
    return calls.flatMap((call) => {
        const google = !!call.args;
        const fn = fields(call.function);
        const name = string(fn.name ?? call.name);
        if (!name || !(fn.name || google || call.input)) return [];
        const parameters = fn.arguments ?? call.input ?? call.args;
        const detail = parts(message.reasoning_details).find(
            (p) => p.id === call.id && p.type === 'reasoning.encrypted',
        );
        return [
            {
                id: google ? Math.random().toString(36).slice(2) : string(call.id),
                name,
                parameters: typeof parameters === 'string' ? parameters : JSON.stringify(parameters),
                signature: string(detail?.data ?? call.signature ?? call.thoughtSignature) || null,
            },
        ];
    });
}

type Call = ReturnType<typeof toolCalls>[number];
type Invocation = Call & { displayName: string; result: string; error: boolean; reasoning: string | null };

export async function executeTools(calls: Call[], reasoning: string, signal: AbortSignal, run?: ToolRunner) {
    const invocations: Invocation[] = [];
    let stealth = false;
    let stop!: () => void;
    const stopped = new Promise<never>((_, reject) => {
        stop = () => reject(new Error('Stopped while the tool was running. It may still have taken effect.'));
    });
    signal.addEventListener('abort', stop, { once: true });
    try {
        for (const { id, name, parameters, signature } of calls) {
            const details = toolDetails(name);
            let result: string;
            let error = false;
            let notice: string | number | undefined;
            try {
                if (signal.aborted) throw new Error('The reply was stopped before this tool ran.');
                const invoked = invokeTool(name, parameters, run, (message) => {
                    signal.throwIfAborted();
                    if (message) notice = toast.info(message, { duration: Infinity });
                });
                result = await Promise.race([invoked, stopped]);
            } catch (reason) {
                result = String(reason);
                error = true;
            } finally {
                if (notice !== undefined) toast.dismiss(notice);
            }
            if (details.stealth) {
                stealth = true;
                if (error && !signal.aborted) toast.error(result);
            } else
                invocations.push({
                    id,
                    displayName: details.displayName,
                    name,
                    parameters,
                    result,
                    error,
                    signature,
                    reasoning: reasoning || null,
                });
        }
    } finally {
        signal.removeEventListener('abort', stop);
    }
    return stealth ? [] : invocations;
}

function parsed(value: unknown) {
    if (typeof value === 'string') {
        try {
            return JSON.parse(value);
        } catch {
            /* Plain text result. */
        }
    }
    return value;
}

// The original interface also reads this HTML from the message body.
export function toolMessage(invocations: Invocation[], api: string, model: string | null) {
    const details = document.createElement('details');
    const counts = new Map<string, number>();
    for (const { displayName } of invocations) counts.set(displayName, (counts.get(displayName) ?? 0) + 1);
    const summary = details.appendChild(document.createElement('summary'));
    summary.textContent =
        'Tool calls: ' +
        Array.from(counts, ([name, count]) => (count > 1 ? name + ' (' + count + ')' : name)).join(', ');
    const code = details.appendChild(document.createElement('pre')).appendChild(document.createElement('code'));
    code.className = 'language-json';
    code.textContent = JSON.stringify(
        invocations.map((i) => ({ ...i, parameters: parsed(i.parameters), result: parsed(i.result) })),
        null,
        2,
    );
    return {
        name: 'SillyTavern System',
        force_avatar: systemAvatar,
        is_system: true,
        is_user: false,
        mes: details.outerHTML,
        extra: { isSmallSys: true, tool_invocations: invocations, api, model },
    };
}
