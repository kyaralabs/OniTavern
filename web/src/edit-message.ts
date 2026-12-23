import { substituteParams } from '#shared/macros/macro-system.js';
import { regex_placement } from '#shared/regex.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { beginMacros } from './chat-macros.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import { splitReasoning } from './reasoning.ts';
import { fields, loadSolo, string } from './solo.ts';

export async function editMessage(
    chat: ChatSession,
    index: number,
    avatar: string,
    settings: Settings,
    text: string,
    reasoning: string,
    signal: AbortSignal,
) {
    const row = chat.messages[index];
    const extra = { ...fields(row.extra) };
    const previous = string(extra.reasoning);
    let mes = string(row.mes);
    if (text === mes && reasoning === previous) return;
    const metadata = structuredClone(chat.metadata ?? {});
    const solo = await loadSolo(avatar, settings, metadata, signal);
    signal.throwIfAborted();
    const { counter, checkMacros } = beginMacros(solo, chat.messages, chat.file, 'edit', {}, chat.draft);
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
        if (/\{\{bias\s/i.test(text)) throw new Error('Use the current interface for inline bias.');
        mes = substituteParams(solo.power.trim_spaces === false ? text : text.trim());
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
    checkMacros();
    if (solo.power.message_token_count_enabled)
        extra.token_count = counter.getTokenCount(string(extra.reasoning) + mes);
    chat.saveEdit(index, { ...row, mes, extra }, metadata);
}
