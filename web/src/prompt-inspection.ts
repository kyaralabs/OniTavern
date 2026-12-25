import type { ProviderModel } from '#shared/chat-completion-models.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fetchAttachment } from './api.ts';
import type { ChatRows, Target } from './chat.ts';
import { groupContext } from './group-turn.ts';
import { loadLore } from './lore.ts';
import { prepareTurn } from './solo-prompt.ts';
import { fields, loadSolo, string, type Fields } from './solo.ts';

export type PromptInspection = {
    total: number;
    counts: Record<string, number>;
    messages: Record<string, { role: string; content: string }[]>;
    overridden: string[];
    speaker: string;
};

export async function inspectPrompt(
    { avatar, group, file }: Target,
    settings: Settings,
    metadata: Fields,
    messages: ChatRows,
    draft: string,
    worldNames: string[],
    models: ProviderModel[] | null,
    signal: AbortSignal,
): Promise<PromptInspection> {
    // Like the current page, preview the first enabled speaker without rolling a group turn.
    const context = group ? await groupContext(group, signal) : undefined;
    const speaker = context
        ? context.members.find((card) => !context.group.disabled_members?.includes(card.avatar))?.avatar
        : avatar;
    if (!speaker) throw new Error('Enable a group member to preview this prompt.');

    // A dry run can expand stateful macros and scan timed lore. Keep every write local.
    const saved = structuredClone(settings);
    const solo = await loadSolo(speaker, saved, structuredClone(metadata), signal, context, models);
    const lore = await loadLore(solo, saved, worldNames, signal);
    const rows: PromptInspection['messages'] = Object.create(null);
    const { promptManager, checkMacros } = await prepareTurn(
        {
            solo,
            chat: structuredClone(messages),
            source: metadata,
            file,
            text: '',
            lore,
            type: 'normal',
            draft,
            uploads: { extra: {}, read: (url) => fetchAttachment(url, signal) },
            signal,
        },
        (id, role, content) => {
            rows[id] = [{ role, content }];
        },
    );
    checkMacros();
    promptManager.messages?.getCollection().forEach((section) => {
        if (!section.identifier) return;
        const parts = 'flatten' in section ? section.flatten() : [section];
        rows[section.identifier] = parts.map(({ role, content }) => ({
            role,
            content: Array.isArray(content)
                ? content
                      .map((part: unknown) =>
                          fields(part).type === 'image_url' ? '[Image]' : string(fields(part).text),
                      )
                      .join('\n')
                : (content ?? ''),
        }));
    });
    return {
        speaker: solo.name2,
        total: promptManager.tokenUsage,
        counts: promptManager.tokenCounts,
        messages: rows,
        overridden: promptManager.overriddenPrompts,
    };
}
