import { expect, test } from 'vitest';
import { matchModel, modelSelection, requestModel } from '../../public/scripts/chat-completion-models.js';

test('a model ID wins over another model’s label and both win over a fuzzy hit', () => {
    const choices = [
        { id: 'first', text: 'Shared', group: '' },
        { id: 'shared', text: 'Second', group: '' },
    ];
    const resolve = (query) => matchModel('openai', choices, query, () => choices[0])?.id;
    expect(resolve(' SHARED ')).toBe('shared');
    expect(resolve('second')).toBe('shared');
    expect(resolve('typo')).toBe('first');
});

test('Mistral keeps a pending ID but never falls back to an embedding model', () => {
    const settings = { chat_completion_source: 'mistralai', mistralai_model: 'embed' };
    const pending = modelSelection(settings, null, {}, '');
    expect(pending.id).toBe('embed');
    const data = [
        { id: 'embed', capabilities: { completion_chat: false } },
        { id: 'large', capabilities: { completion_chat: true } },
    ];
    const result = modelSelection(settings, data, {}, '');
    expect(result.id).toBe('large');
    expect(result.choices.map((choice) => choice.id)).toEqual(['large']);
    expect(settings.mistralai_model).toBe('embed');
    const empty = modelSelection(settings, [data[0]], {}, '');
    expect(empty.choices).toEqual([]);
    expect(empty.id).toBe('');
});

test('Google keeps offline choices and live limits without adding a duplicate', () => {
    const settings = { chat_completion_source: 'makersuite', google_model: 'gemini-3.7-flash' };
    const data = [{ id: 'preview' }, { id: settings.google_model, inputTokenLimit: 65536 }];
    const { id, choices, models } = modelSelection(settings, data, {}, '');
    expect(id).toBe(settings.google_model);
    expect(choices.filter((choice) => choice.id === id)).toHaveLength(1);
    expect(choices.at(-1)).toMatchObject({ id: 'preview', group: 'Other' });
    expect(models.find((model) => model.id === id)?.inputTokenLimit).toBe(65536);
});

test('OpenAI offers external IDs only when enabled and falls back to the configured default', () => {
    const settings = { chat_completion_source: 'openai', openai_model: 'external' };
    const defaults = { openai_model: 'gpt-4o' };
    const data = [{ id: 'external' }, { id: 'gpt-4o' }];
    const hidden = modelSelection(settings, data, defaults, '');
    expect(hidden.id).toBe('gpt-4o');
    expect(hidden.choices.some((choice) => choice.id === 'external')).toBe(false);
    const enabled = { ...settings, show_external_models: true };
    expect(modelSelection(enabled, null, defaults, '').id).toBe('external');
    const visible = modelSelection(enabled, data, defaults, '');
    expect(visible.id).toBe('external');
    expect(visible.choices.filter((choice) => choice.id === 'gpt-4o')).toHaveLength(1);
    expect(modelSelection(enabled, [], defaults, '').id).toBe('gpt-4o');
});

test('OpenRouter groups sorted models and falls back to the website when an ID disappears', () => {
    const settings = {
        chat_completion_source: 'openrouter',
        openrouter_model: 'old',
        group_models: true,
        sort_models: 'context_length',
    };
    const data = [
        { id: 'a/short', context_length: 1 },
        { id: 'b/mid', context_length: 2 },
        { id: 'a/long', context_length: 3 },
    ];
    const { id, choices } = modelSelection(settings, data, {}, 'Website');
    expect(choices.map((choice) => choice.id)).toEqual(['OR_Website', 'a/long', 'a/short', 'b/mid']);
    expect(id).toBe('OR_Website');
    expect(requestModel('openrouter', id)).toBeNull();
    expect(requestModel('custom', id)).toBe(id);
});

test('an Azure deployment reports its first model and clears it on an empty response', () => {
    const settings = {
        chat_completion_source: 'azure_openai',
        azure_openai_model: 'previous',
        azure_deployment_name: 'production',
    };
    expect(modelSelection(settings, [{ id: 'z' }, { id: 'a' }], {}, '').id).toBe('z');
    expect(modelSelection(settings, [], {}, '').id).toBe('');
});
