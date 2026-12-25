import { regex_placement, runRegexScript } from './regex.js';
import { isFalseBoolean, isTrueBoolean } from './strings.js';

/** @import { RegexScript } from './regex.js' */
/** @import { SlashCommand } from './slash-commands/SlashCommand.js' */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Upgrade old global scripts in place, before validating them or building a prompt.
 * @param {unknown[]} scripts
 * @param {() => string} uuid
 */
export function migrateRegexScripts(scripts, uuid) {
    let changed = false;
    for (const script of scripts) {
        if (!isRecord(script)) continue;
        if (!script.id) {
            script.id = uuid();
            changed = true;
        }

        let placement = Array.isArray(script.placement) ? script.placement : [];
        if (placement.includes(regex_placement.MD_DISPLAY)) {
            placement = (placement.length === 1 ? Object.values(regex_placement) : placement).filter(
                (p) => p !== regex_placement.MD_DISPLAY,
            );
            script.markdownOnly = true;
            script.promptOnly = true;
        }
        // The old sendAs placement (4) became a slash command.
        if (placement.includes(4)) {
            placement = placement.length === 1 ? [regex_placement.SLASH_COMMAND] : placement.filter((p) => p !== 4);
        }
        if (placement !== script.placement) {
            script.placement = placement;
            changed = true;
        }
    }
    return changed;
}

/**
 * @overload
 * @param {RegexScript[]} scripts
 * @param {unknown} order
 * @returns {RegexScript[] | undefined}
 */
/**
 * @overload
 * @param {unknown} scripts
 * @param {unknown} order
 * @returns {(Record<string, unknown> & {disabled: boolean})[] | undefined}
 */
/**
 * An absent list leaves the scope alone. An empty list disables all scripts.
 * As in the original editor, unlisted scripts retain their order ahead of listed ones.
 * @param {unknown} scripts
 * @param {unknown} order
 */
export function orderedScripts(scripts, order) {
    if (!Array.isArray(scripts) || !scripts.length || !Array.isArray(order)) return;
    const ids = order.map((item) => item?.id);
    return scripts
        .map((item) => (isRecord(item) ? item : {}))
        .sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
        .map((script) => ({ ...script, disabled: !ids.includes(script.id) }));
}

/** @param {unknown} name */
function normalized(name) {
    return typeof name === 'string'
        ? name
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .toLowerCase()
        : undefined;
}

/**
 * @param {object} host
 * @param {() => RegexScript[]} host.scripts
 * @param {() => {id?: unknown, name?: unknown, isSelected?: unknown}[] | undefined} host.presets
 * @param {(script: RegexScript, disabled: boolean) => Promise<void>} host.toggle
 * @param {(id: string) => Promise<void>} host.select
 * @param {(message: string) => void} host.warning
 * @param {(message: string) => void} host.success
 * @returns {SlashCommand[]}
 */
export function createRegexCommands(host) {
    // A non-blocking selection was visible in the old dropdown before the chat reloaded.
    /** @type {string | undefined} */
    let pendingPreset;

    /** @param {string} name @param {boolean} [exactAccents] */
    function find(name, exactAccents = false) {
        if (!name) {
            host.warning('No regex script name provided.');
            return;
        }
        // Only /regex distinguishes accents. All four commands ignore case.
        const match = exactAccents ? name.toLowerCase() : normalized(name);
        const script = host
            .scripts()
            .find((item) => (exactAccents ? item.scriptName?.toLowerCase() : normalized(item.scriptName)) === match);
        if (!script) host.warning(`Regex script "${name}" not found.`);
        return script;
    }

    return [
        {
            name: 'regex',
            namedArgumentList: [{ name: 'name' }],
            callback(args, value) {
                const name = String(args.name ?? '');
                const script = find(name, true);
                if (!script) return value;
                if (script.disabled) {
                    host.warning(`Regex script "${name}" is disabled.`);
                    return value;
                }
                return runRegexScript(script, String(value));
            },
        },
        {
            name: 'regex-state',
            namedArgumentList: [],
            callback(_, name) {
                const script = find(String(name));
                return script ? String(!script.disabled) : '';
            },
        },
        {
            name: 'regex-toggle',
            namedArgumentList: [{ name: 'state' }, { name: 'quiet' }],
            async callback(args, name) {
                if (typeof name !== 'string') throw new Error('Script name must be a string.');
                const script = find(name);
                if (!script) return '';
                const state = String(args.state);
                const disabled = isTrueBoolean(state) ? false : isFalseBoolean(state) ? true : !script.disabled;
                await host.toggle(script, disabled);
                if (!isTrueBoolean(String(args.quiet))) {
                    host.success(`Regex script '${name}' has been ${disabled ? 'disabled' : 'enabled'}.`);
                }
                return script.scriptName;
            },
        },
        {
            name: 'regex-preset',
            namedArgumentList: [{ name: 'await' }, { name: 'quiet' }],
            async callback(args, value) {
                const presets = host.presets() ?? [];
                const name = String(value ?? '').trim();
                if (!name) return pendingPreset ?? String((presets.find((p) => p.isSelected) ?? presets[0])?.id ?? '');

                const match = normalized(name);
                const id = presets.find((p) => normalized(p.id) === match || normalized(p.name) === match)?.id;
                if (!id || typeof id !== 'string') {
                    if (!isTrueBoolean(String(args.quiet))) host.warning(`Regex preset "${name}" not found`);
                    return '';
                }

                pendingPreset = id;
                const selection = host.select(id).finally(() => {
                    if (pendingPreset === id) pendingPreset = undefined;
                });
                if (isFalseBoolean(String(args.await))) {
                    void selection.catch((error) => console.error('Could not apply the regex preset', error));
                } else {
                    await selection;
                }
                return id;
            },
        },
    ];
}
