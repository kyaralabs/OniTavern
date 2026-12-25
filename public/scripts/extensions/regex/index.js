import {
    characters,
    eventSource,
    event_types,
    getCurrentChatId,
    reloadCurrentChat,
    saveSettingsDebounced,
    this_chid,
} from '../../../script.js';
import { extension_settings, renderExtensionTemplateAsync } from '../../extensions.js';
import { selected_group } from '../../group-chats.js';
import { t } from '../../i18n.js';
import { callGenericPopup, POPUP_TYPE } from '../../popup.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import {
    ARGUMENT_TYPE,
    SlashCommandArgument,
    SlashCommandNamedArgument,
} from '../../slash-commands/SlashCommandArgument.js';
import { commonEnumProviders, enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { SlashCommandEnumValue, enumTypes } from '../../slash-commands/SlashCommandEnumValue.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { accountStorage } from '../../util/AccountStorage.js';
import { escapeHtml, uuidv4 } from '../../utils.js';
import { regexProvider, SCRIPT_TYPES } from '#shared/regex.js';
import {
    allowPresetScripts,
    allowScopedScripts,
    createRegexCommands,
    disallowPresetScripts,
    disallowScopedScripts,
    getCurrentPresetAPI,
    getCurrentPresetName,
    getRegexScripts,
    getScriptsByType,
    isPresetScriptsAllowed,
    isScopedScriptsAllowed,
    migrateRegexScripts,
    orderedScripts,
    saveScriptsByType,
} from './engine.js';

/** @import { RegexScript } from '#shared/regex.js' */

/**
 * @typedef {object} RegexPreset
 * @property {string} id
 * @property {string} name
 * @property {boolean} isSelected
 * @property {{id: string}[]} [global]
 * @property {{id: string}[]} [scoped]
 * @property {{id: string}[]} [preset]
 */

const scopes = {
    [SCRIPT_TYPES.GLOBAL]: 'global',
    [SCRIPT_TYPES.PRESET]: 'preset',
    [SCRIPT_TYPES.SCOPED]: 'scoped',
};

/** @param {RegexScript} script */
function scriptType(script) {
    return Object.values(SCRIPT_TYPES).find((type) => getScriptsByType(type).includes(script));
}

/** @param {RegexScript} script @param {boolean} disabled */
async function toggleScript(script, disabled) {
    const type = scriptType(script);
    if (type === undefined) throw new Error('Regex script unavailable.');
    script.disabled = disabled;
    script.id ||= uuidv4();
    await saveScriptsByType(getScriptsByType(type), type);
    if (type === SCRIPT_TYPES.SCOPED) allowScopedScripts(characters[this_chid]);
    if (type === SCRIPT_TYPES.PRESET) allowPresetScripts(getCurrentPresetAPI(), getCurrentPresetName());
    saveSettingsDebounced();
    if (getCurrentChatId()) await reloadCurrentChat();
}

/** @param {string} id */
async function selectPreset(id) {
    const presets = extension_settings.regex_presets;
    const preset = presets.find((p) => p.id === id);
    if (!preset) throw new Error('Regex preset unavailable.');
    for (const type of Object.values(SCRIPT_TYPES)) {
        const scripts = orderedScripts(getScriptsByType(type), preset[scopes[type]]);
        if (scripts) await saveScriptsByType(scripts, type);
    }
    if (getCurrentChatId()) await reloadCurrentChat();
    for (const item of presets) item.isSelected = item.id === id;
    saveSettingsDebounced();
}

function registerCommands() {
    const [run, state, toggle, preset] = createRegexCommands({
        scripts: getRegexScripts,
        presets: () => extension_settings.regex_presets,
        toggle: toggleScript,
        select: selectPreset,
        warning: (message) => toastr.warning(message),
        success: (message) => toastr.success(message),
    });

    const scriptName = {
        description: 'script name',
        isRequired: true,
        enumProvider: () =>
            getRegexScripts().map((script) => {
                const type = scriptType(script);
                const scope = scopes[type];
                return new SlashCommandEnumValue(
                    script.scriptName,
                    `${enumIcons.getStateIcon(!script.disabled)} [${scope}] ${script.findRegex}`,
                    type === SCRIPT_TYPES.GLOBAL ? enumTypes.enum : enumTypes.name,
                    scope[0].toUpperCase(),
                );
            }),
    };
    const quiet = SlashCommandNamedArgument.fromProps({
        name: 'quiet',
        description: 'Suppress the toast message',
        typeList: [ARGUMENT_TYPE.BOOLEAN],
        defaultValue: 'false',
        enumList: commonEnumProviders.boolean('trueFalse')(),
    });

    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...run,
            namedArgumentList: [SlashCommandNamedArgument.fromProps({ ...scriptName, name: 'name' })],
            unnamedArgumentList: [SlashCommandArgument.fromProps({ description: 'input' })],
            returns: 'replaced text',
            helpString: 'Runs a Regex extension script by name on the provided string. The script must be enabled.',
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...state,
            namedArgumentList: [],
            unnamedArgumentList: [SlashCommandArgument.fromProps(scriptName)],
            returns: 'true (for enabled) or false (for disabled)',
            helpString: 'Returns the current state of a regex script.',
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...toggle,
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'state',
                    description: 'Enable, disable or toggle the script',
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    defaultValue: 'toggle',
                    enumList: commonEnumProviders.boolean('onOffToggle')(),
                }),
                quiet,
            ],
            unnamedArgumentList: [SlashCommandArgument.fromProps(scriptName)],
            returns: 'The name of the script that was toggled',
            helpString: 'Toggles a regex script. Use <code>/regex-toggle state=off MyScript</code> to disable it.',
        }),
    );
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            ...preset,
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'await',
                    description: 'Wait for the preset and chat reload to finish',
                    typeList: [ARGUMENT_TYPE.BOOLEAN],
                    defaultValue: 'true',
                    enumList: commonEnumProviders.boolean('trueFalse')(),
                }),
                quiet,
            ],
            unnamedArgumentList: [
                SlashCommandArgument.fromProps({
                    description: 'regex preset name or ID',
                    enumProvider: () =>
                        extension_settings.regex_presets.map(
                            (x) => new SlashCommandEnumValue(x.id, x.name, enumTypes.enum, enumIcons.preset),
                        ),
                }),
            ],
            returns: 'current preset ID',
            helpString: t`Selects a regex preset by name or ID. Gets the current regex preset ID if no argument is provided.`,
        }),
    );
}

// The former editor assigned IDs to embedded scripts as it rendered each new context.
function ensureScriptIds() {
    for (const script of getRegexScripts()) script.id ||= uuidv4();
}

/** @param {string} key @param {string} template */
async function askOnce(key, template) {
    if (accountStorage.getItem(key)) return false;
    accountStorage.setItem(key, 'true');
    const html = await renderExtensionTemplateAsync('regex', template, {});
    return callGenericPopup(html, POPUP_TYPE.CONFIRM, '');
}

async function checkCharacter() {
    const character = !selected_group && characters[this_chid];
    if (character && getScriptsByType(SCRIPT_TYPES.SCOPED).length && !isScopedScriptsAllowed(character)) {
        if (await askOnce(`AlertRegex_${character.avatar}`, 'embeddedScripts')) {
            allowScopedScripts(character);
            await reloadCurrentChat();
        }
    }
    regexProvider.clear();
    ensureScriptIds();
}

async function checkPreset() {
    ensureScriptIds();
    const scripts = getScriptsByType(SCRIPT_TYPES.PRESET);
    if (!scripts.length) return;
    const apiId = getCurrentPresetAPI();
    const name = getCurrentPresetName();
    if (!isPresetScriptsAllowed(apiId, name)) {
        if (await askOnce(`AlertRegex_${apiId}_${name}`, 'presetEmbeddedScripts')) {
            allowPresetScripts(apiId, name);
            if (getCurrentChatId()) await reloadCurrentChat();
        }
    } else if (getCurrentChatId() && scripts.some((script) => !script.disabled)) {
        toastr.info(
            t`Reload the chat for regex to take effect` + '<br><u>' + t`Click here to reload immediately` + '</u>',
            t`Preset '${escapeHtml(name)}' contains enabled regex scripts`,
            { timeOut: 5000, escapeHtml: false, onclick: reloadCurrentChat },
        );
    }
}

function onPresetRenamed({ apiId, oldName, newName }) {
    const oldKey = `AlertRegex_${apiId}_${oldName}`;
    const value = accountStorage.getItem(oldKey);
    if (value) {
        accountStorage.setItem(`AlertRegex_${apiId}_${newName}`, value);
        accountStorage.removeItem(oldKey);
    }
    if (isPresetScriptsAllowed(apiId, oldName)) {
        disallowPresetScripts(apiId, oldName);
        allowPresetScripts(apiId, newName);
    }
}

export function init() {
    if (!Array.isArray(extension_settings.regex)) extension_settings.regex = [];
    if (!Array.isArray(extension_settings.regex_presets)) extension_settings.regex_presets = [];
    if (extension_settings.disabledExtensions.includes('regex')) return;
    if (migrateRegexScripts(extension_settings.regex, uuidv4)) saveSettingsDebounced();
    ensureScriptIds();
    registerCommands();

    const link = document.createElement('a');
    link.className = 'menu_button menu_button_icon';
    link.textContent = 'Edit scripts in Settings → Automation → Regex';
    function updateLink() {
        const file = getCurrentChatId();
        const avatar = !selected_group && characters[this_chid]?.avatar;
        link.href = '/next#settings' + (file && avatar ? '?' + new URLSearchParams({ file, avatar }) : '');
    }
    updateLink();
    document.getElementById('regex_container').append(link);

    eventSource.on(event_types.CHAT_CHANGED, updateLink);
    eventSource.on(event_types.CHAT_CHANGED, checkCharacter);
    eventSource.on(event_types.CHARACTER_DELETED, ({ character }) => {
        if (!character?.avatar) return;
        const key = `AlertRegex_${character.avatar}`;
        if (accountStorage.getItem(key)) accountStorage.removeItem(key);
        disallowScopedScripts(characters?.[this_chid]);
    });
    eventSource.on(event_types.PRESET_RENAMED_BEFORE, onPresetRenamed);
    eventSource.on(event_types.PRESET_CHANGED, checkPreset);
    eventSource.on(event_types.PRESET_DELETED, ({ apiId, name }) => {
        const key = `AlertRegex_${apiId}_${name}`;
        if (accountStorage.getItem(key)) accountStorage.removeItem(key);
        disallowPresetScripts(apiId, name);
    });
}
