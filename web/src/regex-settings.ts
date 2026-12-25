import { migrateRegexScripts, orderedScripts } from '#shared/regex-commands.ts';
import { SCRIPT_TYPES, type RegexScript } from '#shared/regex.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import { getCharacter, updateCharacter, editedCards, type Character } from './characters.ts';
import { newIntegrity } from './chat.ts';
import type { CommandHost } from './command-host.ts';
import type { Connection } from './connection.svelte.ts';
import type { ProfileChange } from './connection-profiles.ts';
import { fields, string, type Fields } from './fields.ts';
import { permission, regexEnabled, scriptSchema, scripts, type Scope } from './regex-script.ts';

export const locations = { global: 'Global', preset: 'Writing preset', scoped: 'Character' };
export const scopes: Scope[] = ['global', 'preset', 'scoped'];

export function regexPresets(settings: Settings) {
    if (!regexEnabled(settings)) return;
    const saved = fields(settings.extension_settings).regex_presets;
    return Array.isArray(saved) ? saved.map(fields) : [];
}

export function regexPreset(settings: Settings, id: string) {
    const presets = regexPresets(settings);
    return (
        presets?.find((item) => item.id === id) ??
        presets?.find((item) =>
            [item.id, item.name].some(
                (value) => string(value).localeCompare(id, undefined, { sensitivity: 'base' }) === 0,
            ),
        )
    );
}

// Give the editor defaults without rewriting untouched records on save or export.
// Even an unreadable entry keeps its place until the user explicitly deletes it.
const originals = new WeakMap<RegexScript, { raw: unknown; invalid: boolean }>();

export function invalidScript(script: RegexScript) {
    return originals.get(script)?.invalid;
}

export function originalScript(script: RegexScript) {
    const original = originals.get(script);
    return original ? original.raw : script;
}

function readScope(value: unknown): RegexScript[] {
    if (value == null) return [];
    if (!Array.isArray(value)) throw new Error('Invalid script list.');
    return value.map((raw) => {
        const parsed = scriptSchema.safeParse(raw);
        const script = parsed.success
            ? parsed.data
            : scriptSchema.parse({
                  scriptName: string(fields(raw).scriptName) || 'Unnamed script',
                  disabled: true,
              });
        originals.set(script, { raw, invalid: !parsed.success });
        return script;
    });
}

export function readScripts(saved: Settings, card?: Character) {
    const writing = saved.oai_settings ?? saved;
    return {
        global: readScope(fields(saved.extension_settings).regex),
        preset: readScope(fields(writing.extensions).regex_scripts),
        scoped: readScope(card?.data.extensions?.regex_scripts),
    };
}

export async function importScripts(files: File[]) {
    const imported = [];
    for (const file of files) {
        const value = JSON.parse(await file.text());
        const list = Array.isArray(value) ? value : [value];
        migrateRegexScripts(list, newIntegrity);
        for (const script of scripts.parse(list)) {
            if (!script.scriptName.trim()) throw new Error('Missing script name.');
            imported.push({ ...script, id: newIntegrity() });
        }
    }
    return imported;
}

function writingScripts(change: ProfileChange, connection: Connection, value: unknown[]) {
    const saved = change.settings.oai_settings ?? change.settings;
    const name = saved.preset_settings_openai ?? 'Default';
    saved.extensions = { ...fields(saved.extensions), regex_scripts: value };
    // Update only the embedded scripts. Unsaved generation settings are not part of this edit.
    const original = change.save?.preset ?? connection.library.openai.get(name);
    if (!original) return;
    const preset = { ...original, extensions: { ...fields(original.extensions), regex_scripts: value } };
    change.save = { name, preset };
}

async function writeCard(card: Character, scripts: unknown[]) {
    await updateCharacter(card, { regex_scripts: scripts });
    editedCards.set(card.avatar, Date.now());
}

// Order only readable scripts. Keep unknown entries in their original slots
// so applying a preset never edits the only copy the user can export.
function orderScope(value: unknown, order: unknown): unknown[] | undefined {
    if (!Array.isArray(value) || !Array.isArray(order)) return;
    const readable = value.map((item) => scriptSchema.safeParse(item).success);
    const ordered = orderedScripts(
        value.filter((_, i) => readable[i]),
        order,
    );
    if (!ordered) return;
    let index = 0;
    return value.map((item, i) => (readable[i] ? ordered[index++] : item));
}

export function applyRegex(change: ProfileChange, connection: Connection, id: string, avatar?: string) {
    const settings = change.settings;
    const options = regexPresets(settings);
    if (!options) return;
    const preset = regexPreset(settings, id);
    if (!preset) throw new Error('Regex preset unavailable. Edit the profile to exclude it.');
    const extensions = fields(settings.extension_settings);
    for (const entry of options) entry.isSelected = entry.id === preset.id;
    const global = orderScope(extensions.regex, preset.global);
    if (global) extensions.regex = global;
    const saved = settings.oai_settings ?? settings;
    const scripts = orderScope(fields(saved.extensions).regex_scripts, preset.preset);
    if (scripts) writingScripts(change, connection, scripts);
    if (avatar && Array.isArray(preset.scoped)) {
        return async () => {
            const card = await getCharacter(avatar);
            const scripts = orderScope(card.data.extensions?.regex_scripts, preset.scoped);
            if (scripts) await writeCard(card, scripts);
        };
    }
}

export type RegexEdit = Partial<Record<Scope, RegexScript[]>> & {
    presets?: Fields[];
    allowed?: { scope: 'scoped' | 'preset'; value: boolean };
    enabled?: boolean;
    apply?: string;
    moveFrom?: Scope;
};

// The editor and slash commands edit the same three files under one settings revision.
export async function saveRegex(
    connection: Connection,
    base: Settings,
    card: Character | undefined,
    edit: RegexEdit,
    host?: CommandHost,
) {
    if (base !== connection.settings || (!host && (connection.generating || connection.inspecting)))
        throw new Error('Settings changed or are in use. Reopen Regex and try again.');
    const change: ProfileChange = {
        apiId: 'openai',
        kind: 'regex',
        settings: structuredClone(base),
        moveFrom: edit.moveFrom === 'global' ? undefined : edit.moveFrom,
    };
    const next = change.settings;
    const extensions = fields(next.extension_settings);
    next.extension_settings = extensions;
    if (edit.enabled !== undefined) {
        const disabled = Array.isArray(extensions.disabledExtensions)
            ? extensions.disabledExtensions.filter((id) => id !== 'regex')
            : [];
        extensions.disabledExtensions = edit.enabled ? disabled : [...disabled, 'regex'];
        if (edit.enabled && Array.isArray(extensions.regex)) migrateRegexScripts(extensions.regex, newIntegrity);
    }
    if (edit.presets) extensions.regex_presets = edit.presets;
    if (edit.global) extensions.regex = edit.global.map(originalScript);
    if (edit.preset) writingScripts(change, connection, edit.preset.map(originalScript));
    if (edit.allowed) {
        const key = edit.allowed.scope === 'preset' ? connection.presetName : card?.avatar;
        if (!key) throw new Error('Choose a character or writing preset.');
        change.settings = permission(next, edit.allowed.scope, key).change(edit.allowed.value);
    }
    let scoped: unknown[] | undefined = edit.scoped?.map(originalScript);
    if (edit.apply) {
        applyRegex(change, connection, edit.apply);
        scoped = orderScope(card?.data.extensions?.regex_scripts, regexPreset(next, edit.apply)?.scoped);
    }
    if (scoped) {
        if (!card?.avatar) throw new Error('Open a character chat first.');
        const replacement = scoped;
        change.beforeSave = async () => {
            const current = await getCharacter(card.avatar);
            if (
                JSON.stringify(current.data.extensions?.regex_scripts) !==
                JSON.stringify(card.data.extensions?.regex_scripts)
            )
                throw new Error('Character scripts changed. Reopen Regex to refresh.');
            await writeCard(current, replacement);
        };
    }
    const saved =
        change.beforeSave || change.save
            ? await connection.saveConfiguration(change, host?.settings)
            : await connection.savePreferences(base, change.settings);
    if (!saved)
        throw new Error(
            connection.stale
                ? 'Reload to check your saved scripts.'
                : 'Could not save. Finish any AI edits and try again.',
        );
    if (card && scoped) card.data.extensions = { ...card.data.extensions, regex_scripts: scoped };
    if (host) {
        host.settings = connection.settings ?? change.settings;
        host.settingsChanged();
    }
}

function activeCard(host: CommandHost) {
    return host.solo.hasSpeaker && host.solo.card.avatar ? host.solo.card : undefined;
}

export function selectRegexPreset(connection: Connection, host: CommandHost, id: string) {
    return saveRegex(connection, host.settings, activeCard(host), { apply: id }, host);
}

export async function toggleRegex(connection: Connection, host: CommandHost, script: RegexScript, disabled: boolean) {
    const types = { global: SCRIPT_TYPES.GLOBAL, preset: SCRIPT_TYPES.PRESET, scoped: SCRIPT_TYPES.SCOPED };
    for (const scope of scopes) {
        const list = host.regex().getScriptsByType(types[scope]);
        const index = list.indexOf(script);
        if (index < 0) continue;
        const updated = list.slice();
        updated[index] = { ...script, id: script.id || newIntegrity(), disabled };
        const edit: RegexEdit = { [scope]: updated };
        if (scope !== 'global') edit.allowed = { scope, value: true };
        return saveRegex(connection, host.settings, activeCard(host), edit, host);
    }
    throw new Error('Could not find that script.');
}
