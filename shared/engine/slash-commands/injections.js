import { extension_prompt_roles, extension_prompt_types } from '../prompt-constants.js';
import { isTrueBoolean } from '../strings.js';
import { SlashCommandClosure } from './SlashCommandClosure.js';

export const SCRIPT_PROMPT_KEY = 'script_inject_';

/**
 * Converts a SlashCommandClosure to a filter function that returns a boolean.
 * @param {SlashCommandClosure} closure
 * @returns {() => Promise<boolean>}
 */
export function closureToFilter(closure) {
    return async () => {
        try {
            const localClosure = closure.getCopy();
            localClosure.onProgress = () => {};
            const result = await localClosure.execute();
            return typeof result.pipe === 'string' && isTrueBoolean(result.pipe);
        } catch (e) {
            console.error('Error executing filter closure', e);
            return false;
        }
    };
}

/**
 * @param {import('./SlashCommand.js').NamedArguments} args
 * @param {import('./SlashCommand.js').UnnamedArguments} value
 * @param {(text: TemplateStringsArray, ...values: unknown[]) => string} [t]
 */
export function scriptInjection(args, value, t = String.raw) {
    const positions = {
        before: extension_prompt_types.BEFORE_PROMPT,
        after: extension_prompt_types.IN_PROMPT,
        chat: extension_prompt_types.IN_CHAT,
        none: extension_prompt_types.NONE,
    };
    const roles = {
        system: extension_prompt_roles.SYSTEM,
        user: extension_prompt_roles.USER,
        assistant: extension_prompt_roles.ASSISTANT,
    };

    const id = String(args?.id ?? '') || Math.random().toString(36).substring(2);
    const ephemeral = isTrueBoolean(String(args?.ephemeral ?? ''));

    const defaultPosition = 'after';
    const defaultDepth = 4;
    const positionValue = String(args?.position ?? defaultPosition);
    const position = positions[/** @type {keyof typeof positions} */ (positionValue)] ?? positions[defaultPosition];
    const depthValue = Number(args?.depth ?? defaultDepth);
    const depth = isNaN(depthValue) ? defaultDepth : depthValue;
    const roleValue =
        typeof args?.role === 'string'
            ? args.role.toLowerCase().trim()
            : Number(args?.role ?? extension_prompt_roles.SYSTEM);
    const role = roles[/** @type {keyof typeof roles} */ (roleValue)] ?? extension_prompt_roles.SYSTEM;
    const scan = isTrueBoolean(String(args?.scan));
    const filter = args?.filter instanceof SlashCommandClosure ? args.filter.rawText : null;
    value = value || '';
    if (args?.filter && !String(filter ?? '').trim()) {
        throw new Error(t`Failed to parse the filter argument. Make sure it is a valid non-empty closure.`);
    }

    return { id, ephemeral, inject: { value, position, depth, scan, role, filter } };
}

/**
 * @param {Record<string, {value?:unknown, position?:unknown, depth?:unknown, scan?:unknown, role?:unknown}>} injects
 * @param {(text: TemplateStringsArray, ...values: unknown[]) => string} [t]
 */
export function injectionText(injects, t = String.raw) {
    const injectsStr = Object.entries(injects)
        .map(([id, inject]) => {
            const position = Object.entries(extension_prompt_types);
            const positionName = position.find(([_, value]) => value === inject.position)?.[0] ?? t`unknown`;
            return `* **${id}**: <code>${inject.value}</code> (${positionName}, ${t`depth`}: ${inject.depth}, ${t`scan`}: ${inject.scan ?? false}, ${t`role`}: ${inject.role ?? extension_prompt_roles.SYSTEM})`;
        })
        .join('\n');
    return `### ${t`Script injections:`}\n${injectsStr || t`No script injections for the current chat`}`;
}
