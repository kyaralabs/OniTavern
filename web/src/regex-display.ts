import { regex_placement } from '#shared/regex.ts';
import type { ProviderModel } from '#shared/chat-completion-models.ts';
import type { chatRow } from '../../shared/contracts/responses.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import type { Character } from './characters.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import { withDisplayMacros } from './chat-macros.ts';
import { groupContext } from './group-turn.ts';
import type { PreparedChat } from './generation.ts';
import { chatRegex, loadSolo, type Solo } from './solo.ts';

export type DisplayRegex = Awaited<ReturnType<typeof displayRegex>>;

export async function displayRegex(
    chat: ChatSession,
    settings: Settings,
    models: ProviderModel[] | null,
    prepared: PreparedChat | undefined,
    card: Character | undefined,
    signal: AbortSignal,
) {
    // The first group member prepares generation, but nobody is speaking
    // when reading saved group history. Their card scripts must stay off.
    const first = prepared?.first;
    const id = chat.view?.target.group;
    const group = first?.groupContext ?? (id ? await groupContext(id, signal) : undefined);
    const solo =
        first && !group ? first : await loadSolo(card ?? '', settings, chat.metadata ?? {}, signal, group, models);
    const scripts = solo.regex.getRegexScripts({ allowedOnly: true }).filter((s) => s.markdownOnly && !s.disabled);
    if (!scripts.length && !group) return;
    const speakers = new Map<string, Solo>();
    function speakerFor(index: number) {
        const avatar = chat.displaySpeakers.get(chat.messages[index]);
        if (!avatar || !group) return solo;
        const cached = speakers.get(avatar);
        if (cached) return cached;
        const card = group.members.find((member) => member.avatar === avatar);
        if (!card) return solo;
        const member = { ...solo, card, name2: card.name, hasSpeaker: true };
        member.regex = chatRegex(member, settings);
        speakers.set(avatar, member);
        return member;
    }

    return {
        limited: !!group || scripts.some((s) => s.minDepth != null || s.maxDepth != null),
        format(
            source: string,
            row: ReturnType<typeof chatRow.parse>,
            index: number,
            depth: number | undefined,
            reasoning: boolean,
        ) {
            const speaker = speakerFor(index);
            const placement = reasoning
                ? regex_placement.REASONING
                : row.is_user
                  ? regex_placement.USER_INPUT
                  : row.extra?.type === 'narrator'
                    ? regex_placement.SLASH_COMMAND
                    : regex_placement.AI_OUTPUT;
            const input = reasoning && speaker.power.trim_spaces !== false ? source.trim() : source;
            const replace = () =>
                speaker.regex.getRegexedString(input, placement, {
                    isMarkdown: true,
                    characterOverride: reasoning ? '' : (row.name ?? undefined),
                    depth,
                });
            try {
                if (speaker === solo && !scripts.some((s) => s.placement.includes(placement))) return source;
                return withDisplayMacros(
                    speaker,
                    chat.messages,
                    chat.file,
                    replace,
                    () => chat.draft,
                    chat.view?.displayed,
                );
            } catch {
                // A broken imported replacement should not hide the rest of the history.
                return source;
            }
        },
    };
}
