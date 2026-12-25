import { extension_prompt_roles, extension_prompt_types } from '#shared/prompt-constants.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fields, string, type Fields } from './fields.ts';

export function noteSettings(saved: Settings) {
    return fields(fields(saved.extension_settings).note);
}

// A missing field inherits its default. Empty text and an interval of zero are explicit choices.
export function chatNote(note: Fields, metadata: Fields = {}) {
    return {
        note_prompt: string(metadata.note_prompt ?? note.default),
        note_interval: Number(metadata.note_interval ?? note.defaultInterval ?? 1),
        note_position: Number(metadata.note_position ?? note.defaultPosition ?? extension_prompt_types.IN_CHAT),
        note_depth: Number(metadata.note_depth ?? note.defaultDepth ?? 4),
        note_role: Number(metadata.note_role ?? note.defaultRole ?? extension_prompt_roles.SYSTEM),
    };
}

export type ChatNote = ReturnType<typeof chatNote>;

export function noteSchedule(interval: number, inputs: number) {
    if (!(interval > 0)) return;
    const remainder = inputs % interval;
    return { due: interval === 1 || (inputs > 0 && remainder === 0), remaining: interval - remainder };
}

function characterKey(avatar: string) {
    return avatar.replace(/\.[^/.]+$/, '');
}

export function characterNote(note: Fields, avatar: string) {
    const name = characterKey(avatar);
    return fields(Array.isArray(note.chara) && note.chara.find((item) => fields(item).name === name));
}

export function noteDraft(saved: Settings, metadata: Fields, avatar?: string) {
    const note = noteSettings(saved);
    const character = avatar ? characterNote(note, avatar) : {};
    return {
        chat: chatNote(note, metadata),
        defaults: chatNote(note),
        scan: Boolean(note.allowWIScan),
        character: {
            prompt: string(character.prompt),
            position: Number(character.position ?? 0),
            useChara: Boolean(character.useChara),
        },
    };
}

type Draft = ReturnType<typeof noteDraft>;
const defaultKeys = {
    note_prompt: 'default',
    note_interval: 'defaultInterval',
    note_position: 'defaultPosition',
    note_depth: 'defaultDepth',
    note_role: 'defaultRole',
} satisfies Record<keyof ChatNote, string>;

export function noteChanges(saved: Settings, original: Draft, draft: Draft, metadata: Fields, avatar?: string) {
    const note = noteSettings(saved);
    const changes: Fields = {};
    const chat: Fields = {};
    for (const key of Object.keys(defaultKeys) as (keyof ChatNote)[]) {
        const changed = !Object.is(draft.defaults[key], original.defaults[key]);
        if (changed) changes[defaultKeys[key]] = draft.defaults[key];
        // Preserve the open chat when changing a default it was still inheriting.
        if (!Object.is(original.chat[key], draft.chat[key]) || (changed && metadata[key] == null))
            chat[key] = draft.chat[key];
    }
    if (draft.scan !== original.scan) changes.allowWIScan = draft.scan;
    if (avatar && JSON.stringify(original.character) !== JSON.stringify(draft.character)) {
        const name = characterKey(avatar);
        const chara: unknown[] = Array.isArray(note.chara) ? [...note.chara] : [];
        const index = chara.findIndex((item) => fields(item).name === name);
        const edited = { ...fields(chara[index]), name, ...draft.character };
        if (index < 0) chara.push(edited);
        else chara[index] = edited;
        changes.chara = chara;
    }
    const settings = Object.keys(changes).length
        ? {
              ...saved,
              extension_settings: { ...fields(saved.extension_settings), note: { ...note, ...changes } },
          }
        : undefined;
    return { chat, settings };
}
