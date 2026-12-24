import * as z from 'zod/mini';
import type { PromptDefinition, PromptOrderEntry, PromptSettings } from '#shared/chat-completion-prompts.js';
import { chatCompletionDefaultPrompts } from '#shared/prompt-defaults.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { completionSettings, promptOrderId } from './solo.ts';

export const defaults = new Map<string, PromptDefinition>(
    chatCompletionDefaultPrompts.prompts.map((prompt) => [prompt.identifier, prompt]),
);

export function builtIn(prompt: PromptDefinition) {
    return defaults.has(prompt.identifier) || prompt.system_prompt || prompt.marker;
}

function preferences(saved: Settings) {
    const power = saved.power_user;
    return {
        prefer_character_prompt: power?.prefer_character_prompt !== false,
        prefer_character_jailbreak: power?.prefer_character_jailbreak !== false,
        examples: power?.strip_examples ? 'drop' : power?.pin_examples ? 'keep' : 'fit',
        disable_group_trimming: !!power?.disable_group_trimming,
    };
}

export type PromptDraft = {
    prompts: PromptDefinition[];
    order: PromptOrderEntry[];
    preferences: ReturnType<typeof preferences>;
};

export type PromptWork = {
    draft: PromptDraft;
    editing?: { index: number; before?: PromptDefinition };
};

function active(orders: PromptSettings['prompt_order']) {
    return orders.find((item) => String(item.character_id) === String(promptOrderId));
}

export function promptDraft(saved: Settings): PromptDraft {
    const { settings } = completionSettings(saved, null);
    return {
        prompts: settings.prompts,
        order: active(settings.prompt_order)?.order ?? [],
        preferences: preferences(saved),
    };
}

export function withPrompts(saved: Settings, draft: PromptDraft) {
    const next = structuredClone(saved);
    const target = next.oai_settings ?? next;
    const before = promptDraft(saved);
    if (JSON.stringify(before.prompts) !== JSON.stringify(draft.prompts)) {
        target.prompts = draft.prompts;
        delete target.main_prompt;
        delete target.nsfw_prompt;
        delete target.jailbreak_prompt;
    }
    if (JSON.stringify(before.order) !== JSON.stringify(draft.order)) {
        const orders = (target.prompt_order ??= []) as PromptSettings['prompt_order'];
        const current = active(orders);
        if (current) current.order = draft.order;
        else orders.push({ character_id: promptOrderId, order: draft.order });
    }
    const { examples, ...choices } = draft.preferences;
    if (before.preferences.examples !== examples) {
        next.power_user = {
            ...next.power_user,
            strip_examples: examples === 'drop',
            pin_examples: examples === 'keep',
        };
    }
    for (const key of Object.keys(choices) as (keyof typeof choices)[]) {
        if (choices[key] !== before.preferences[key]) (next.power_user ??= {})[key] = choices[key];
    }
    return next;
}

const identifier = z.string().check(z.minLength(1));
const customPrompt = z.looseObject({
    identifier,
    name: z.string(),
    content: z.string(),
    role: z.optional(z.enum(['system', 'assistant', 'user'])),
    marker: z.optional(z.literal(false)),
    system_prompt: z.optional(z.literal(false)),
    injection_position: z.optional(z.union([z.literal(0), z.literal(1)])),
    injection_order: z.optional(z.number()),
    injection_depth: z.optional(z.number()),
    injection_trigger: z.optional(z.array(z.string())),
    forbid_overrides: z.optional(z.boolean()),
});
const promptFile = z.object({
    version: z.literal(1),
    type: z.enum(['full', 'character']),
    data: z.object({
        prompts: z.array(customPrompt),
        prompt_order: z.nullish(z.array(z.looseObject({ identifier, enabled: z.boolean() }))),
    }),
});

export function importPrompts(draft: PromptDraft, file: unknown): PromptDraft {
    const { prompts, prompt_order } = promptFile.parse(file).data;
    const merged = new Map(draft.prompts.map((prompt) => [prompt.identifier, prompt]));
    for (const prompt of prompts) {
        const existing = merged.get(prompt.identifier);
        if (existing && builtIn(existing)) throw new Error('Cannot replace a built-in prompt.');
        // An omitted trigger or placement must not inherit the previous prompt's behavior.
        const extras = Object.fromEntries(
            Object.entries(existing ?? {}).filter(([key]) => !Object.hasOwn(customPrompt.shape, key)),
        );
        merged.set(prompt.identifier, { ...extras, role: 'system', system_prompt: false, marker: false, ...prompt });
    }
    // A shorter order replaces the whole list. Copying numeric keys would keep
    // old entries at the end and could send a prompt twice.
    const order = prompt_order ?? draft.order;
    if (
        prompt_order &&
        (new Set(order.map((item) => item.identifier)).size !== order.length ||
            order.some((item) => !merged.has(item.identifier)))
    )
        throw new Error('Invalid prompt list.');
    return { ...draft, prompts: [...merged.values()], order };
}

export function exportPrompts({ prompts, order }: PromptDraft, listed: boolean) {
    const ids = new Set(order.map((item) => item.identifier));
    const custom = prompts.filter((item) => !builtIn(item) && (!listed || ids.has(item.identifier)));
    const exported = new Set(custom.map((item) => item.identifier));
    return {
        version: 1,
        type: listed ? 'character' : 'full',
        data: {
            prompts: custom,
            prompt_order: order.filter(({ identifier }) => defaults.has(identifier) || exported.has(identifier)),
        },
    };
}
