import { substituteParams } from '#shared/macros/macro-system.ts';
import { regex_placement } from '#shared/regex.ts';
import { removeMacros } from '#shared/slash-commands/messages.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import { messageAttachments } from './attachments.ts';
import { uploadAttachments } from './upload.ts';
import { groupContext } from './group-turn.ts';
import { beginMacros } from './chat-macros.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import { splitReasoning } from './reasoning.ts';
import { fields, loadSolo, string } from './solo.ts';
import { biasFor } from './solo-prompt.ts';

export async function editMessage(
    chat: ChatSession,
    index: number,
    avatar: string,
    settings: Settings,
    text: string,
    reasoning: string,
    { files, removed }: { files: File[]; removed: number[] },
    signal: AbortSignal,
) {
    const row = chat.messages[index];
    const extra = { ...fields(row.extra) };
    const previous = string(extra.reasoning);
    let mes = string(row.mes);
    if (text === mes && reasoning === previous && !files.length && !removed.length) return;
    const metadata = structuredClone(chat.metadata ?? {});
    const context = chat.group ? await groupContext(chat.group, signal) : undefined;
    const member =
        !row.is_user &&
        context?.members.find((card) =>
            row.original_avatar ? card.avatar === row.original_avatar : card.name === row.name,
        );
    const solo = await loadSolo(member ? member.avatar : avatar, settings, metadata, signal, context);
    signal.throwIfAborted();
    const binding = beginMacros(solo, chat.messages, chat.file, 'edit', {}, chat.draft);
    const { getRegexedString } = solo.regex;
    if (text !== mes) {
        const narrator = extra.type === 'narrator';
        const placement = row.is_user
            ? regex_placement.USER_INPUT
            : narrator
              ? regex_placement.SLASH_COMMAND
              : regex_placement.AI_OUTPUT;
        text = getRegexedString(text, placement, {
            characterOverride: narrator ? undefined : string(row.name),
            isEdit: true,
        });
        const bias = await biasFor(text);
        signal.throwIfAborted();
        binding.resume();
        mes = substituteParams(solo.power.trim_spaces === false ? text : text.trim());
        if (bias) mes = removeMacros(mes);
        const parsed = !previous && !reasoning && splitReasoning(solo.power, mes);
        if (parsed) {
            mes = parsed.content;
            if (parsed.reasoning) {
                extra.reasoning = getRegexedString(parsed.reasoning, regex_placement.REASONING);
                extra.reasoning_type = 'parsed';
                delete extra.reasoning_display_text;
            }
        }
        if (mes !== row.mes) {
            delete extra.display_text;
            delete extra.bias;
            metadata.tainted = true;
        }
        if (bias && (row.is_user || row.is_system || narrator)) extra.bias = substituteParams(bias);
    }
    if (reasoning !== previous) {
        const value = getRegexedString(substituteParams(reasoning), regex_placement.REASONING, { isEdit: true });
        if (value !== previous) {
            extra.reasoning = value;
            delete extra.reasoning_display_text;
            if (value) extra.reasoning_type = extra.reasoning_type ? 'edited' : 'manual';
            else {
                delete extra.reasoning_type;
                delete extra.reasoning_duration;
            }
        }
    }
    if (solo.power.message_token_count_enabled)
        extra.token_count = binding.counter.getTokenCount(string(extra.reasoning) + mes);
    if (files.length || removed.length) {
        const saved = messageAttachments(extra, solo.power.media_display);
        const { extra: uploaded } = await uploadAttachments(files, solo.name2, signal);
        signal.throwIfAborted();
        const removedFiles = removed.map((i) => saved.fileSlots[i]);
        const keep = saved.rawFiles.filter((_, i) => !removedFiles.includes(i));
        if (uploaded.files || keep.length !== saved.rawFiles.length) {
            delete extra.file;
            extra.files = [...keep, ...(uploaded.files ?? [])];
        }
        const removedMedia = removed.map((i) => saved.mediaSlots[i - saved.files.length]);
        const media = saved.rawMedia.filter((_, i) => !removedMedia.includes(i));
        if (uploaded.media || media.length !== saved.rawMedia.length) {
            if (extra.image_swipes) extra.media_display = saved.display;
            delete extra.image_swipes;
            delete extra.image;
            extra.media = [...media, ...(uploaded.media ?? [])];
            if (uploaded.media) {
                extra.inline_image = true;
                extra.media_index = media.length + uploaded.media.length - 1;
            } else {
                const selected = saved.mediaSlots[saved.index];
                const slot = removedMedia.includes(selected)
                    ? saved.mediaSlots.find((i) => !removedMedia.includes(i))
                    : selected;
                extra.media_index = slot === undefined ? 0 : media.indexOf(saved.rawMedia[slot]);
                if (!media.length) delete extra.inline_image;
            }
        }
    }
    chat.saveEdit(index, { ...row, mes, extra }, metadata);
}
