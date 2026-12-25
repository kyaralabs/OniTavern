import { joinExtensionPrompts, type ExtensionPrompts } from '#shared/chat-completion.ts';
import { substituteParams } from '#shared/macros/macro-system.ts';
import { extension_prompt_roles, extension_prompt_types, inject_ids } from '#shared/prompt-constants.ts';
import { addWorldInfoToAuthorsNote } from '#shared/world-info-prompt.ts';
import { characterNote, chatNote, noteSchedule } from './authors-note.ts';
import type { Character } from './characters.ts';
import type { ChatRows } from './chat.ts';
import { fields, string, type Solo } from './solo.ts';

const authorsNote = '2_floating_prompt';

export function replaceCardText(power: Solo['power'], value: string, name2Override?: string) {
    const text = substituteParams(value, { replaceCharacterCard: false, name2Override });
    return (power.collapse_newlines ? text.replace(/\n+/g, '\n') : text).replaceAll('\r', '');
}

export function injections(solo: Solo, chat: ChatRows) {
    const { card, note, power, metadata, groupContext } = solo;
    const extensionPrompts: ExtensionPrompts = {};
    const { IN_CHAT } = extension_prompt_types;
    const { USER, ASSISTANT, SYSTEM } = extension_prompt_roles;
    const scanNote = Boolean(note.allowWIScan);

    function setExtensionPrompt(
        id: string,
        value: string,
        position: number,
        depth?: number,
        scan = false,
        role = SYSTEM,
    ) {
        extensionPrompts[id] = { value, position, depth, scan, role };
    }

    function setDepthPrompt(id: string, member: Character, text: string) {
        const { depth, role } = fields(member.data.extensions?.depth_prompt);
        const roleId =
            role === 'user' || role === USER ? USER : role === 'assistant' || role === ASSISTANT ? ASSISTANT : SYSTEM;
        setExtensionPrompt(id, text, IN_CHAT, Number(depth ?? 4), scanNote, roleId);
    }

    return {
        extensionPrompts,
        setExtensionPrompt,
        setSummary(value: string) {
            const settings = solo.memory;
            if (!settings || !value) return;
            const { template, position, depth, scan, role } = settings;
            const summary = value.trim();
            const text = template ? substituteParams(template, { dynamicMacros: { summary } }) : 'Summary: ' + summary;
            setExtensionPrompt('1_memory', text, position, depth, scan, role);
        },
        setDepthPrompts(text: string) {
            let index = 0;
            // Legacy groups with no mode join depth prompts even though they use one card.
            if (groupContext && groupContext.group.generation_mode !== 0) {
                for (const member of groupContext.members) {
                    // Joining muted cards never adds their depth prompts unless they are speaking.
                    if (member.avatar !== card.avatar && groupContext.group.disabled_members?.includes(member.avatar))
                        continue;
                    const value = string(fields(member.data.extensions?.depth_prompt).prompt).trim();
                    const prompt = replaceCardText(power, value, member.name);
                    if (prompt) setDepthPrompt(inject_ids.DEPTH_PROMPT_INDEX(index++), member, prompt);
                }
            }
            if (!index) setDepthPrompt(inject_ids.DEPTH_PROMPT, card, text);
        },
        setFloatingPrompt() {
            const values = chatNote(note, metadata);
            const count = values.note_interval === 1 ? 1 : chat.filter((m) => m.is_user).length;
            if (!noteSchedule(values.note_interval, count)?.due) return;

            let text = values.note_prompt;
            const character = characterNote(note, card.avatar);
            if (character.useChara) {
                const extra = string(character.prompt);
                if (character.position === 1) text = extra + '\n' + text;
                else if (character.position === 2) text += '\n' + extra;
                else text = extra;
            }
            // Even a blank note can receive lore on a turn when it is due.
            setExtensionPrompt(authorsNote, text, values.note_position, values.note_depth, scanNote, values.note_role);
        },
        updateAuthorsNote(prompt: Parameters<typeof addWorldInfoToAuthorsNote>[1]) {
            const current = extensionPrompts[authorsNote];
            if (current) current.value = addWorldInfoToAuthorsNote(current.value, prompt);
        },
        addPersonaDescriptionExtensionPrompt() {
            const persona = string(power.persona_description);
            if (!persona) return;
            const position = power.persona_description_position;
            const current = extensionPrompts[authorsNote];
            if (position === 2 && current) current.value = persona + '\n' + current.value;
            if (position === 3 && current) current.value += '\n' + persona;
            if (position === 4) {
                setExtensionPrompt(
                    'PERSONA_DESCRIPTION',
                    persona,
                    IN_CHAT,
                    Number(power.persona_description_depth ?? 2),
                    true,
                    Number(power.persona_description_role ?? SYSTEM),
                );
            }
        },
        async getExtensionPromptByName(name: string) {
            const prompt = extensionPrompts[name];
            if (!prompt || (prompt.filter && !(await prompt.filter()))) return '';
            return substituteParams(prompt.value);
        },
        getExtensionPrompt(position: number, depth?: number, separator = '\n', role?: number, wrap = true) {
            return joinExtensionPrompts(extensionPrompts, substituteParams, position, depth, separator, role, wrap);
        },
    };
}
