import type { ExtensionPrompts } from '#shared/chat-completion.js';
import { substituteParams } from '#shared/macros/macro-system.js';
import { extension_prompt_roles, extension_prompt_types, inject_ids } from '#shared/prompt-constants.js';
import { addWorldInfoToAuthorsNote } from '#shared/world-info-prompt.js';
import type { Character } from './characters.ts';
import type { ChatRows } from './chat.ts';
import { fields, string, type Solo } from './solo.ts';

const authorsNote = '2_floating_prompt';

export function replaceCardText(power: Solo['power'], value: string, name2Override?: string) {
    const text = substituteParams(value, { replaceCharacterCard: false, name2Override });
    return (power.collapse_newlines ? text.replace(/\n+/g, '\n') : text).replaceAll('\r', '');
}

export function characterNote({ card, note }: Solo) {
    const filename = card.avatar.replace(/\.png$/, '');
    return fields(Array.isArray(note.chara) && note.chara.find((item) => fields(item).name === filename));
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
            const interval = Number(metadata.note_interval ?? note.defaultInterval ?? 1);
            const count = interval === 1 ? 1 : chat.filter((m) => m.is_user).length;
            if (!count || interval <= 0 || count % interval !== 0) return;

            let text = string(metadata.note_prompt ?? note.default);
            const character = characterNote(solo);
            if (character.useChara) {
                const extra = string(character.prompt);
                if (character.position === 1) text = extra + '\n' + text;
                else if (character.position === 2) text += '\n' + extra;
                else text = extra;
            }
            // Even a blank note can receive lore on a turn when it is due.
            setExtensionPrompt(
                authorsNote,
                text,
                Number(metadata.note_position ?? note.defaultPosition ?? IN_CHAT),
                Number(metadata.note_depth ?? note.defaultDepth ?? 4),
                scanNote,
                Number(metadata.note_role ?? note.defaultRole ?? SYSTEM),
            );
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
            return substituteParams(extensionPrompts[name]?.value ?? '');
        },
        async getExtensionPrompt(position: number, depth?: number, separator = '\n', role?: number, wrap = true) {
            const text = Object.keys(extensionPrompts)
                .sort()
                .map((key) => extensionPrompts[key])
                .filter(
                    (p) =>
                        p.value &&
                        p.position === position &&
                        (depth === undefined || p.depth === depth) &&
                        (role === undefined || p.role === role),
                )
                .map((p) => p.value.trim())
                .join(separator);
            return substituteParams(text && wrap ? separator + text + separator : text);
        },
    };
}
