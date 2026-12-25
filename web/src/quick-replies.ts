import sanitize from 'sanitize-filename';
import * as z from 'zod/mini';
import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import type { ChatSession } from './chat-session.svelte.ts';
import type { Connection } from './connection.svelte.ts';
import { fields, string } from './fields.ts';

const off = z._default(z.boolean(), false);
const on = z._default(z.boolean(), true);
const blank = z._default(z.string(), '');
const context = z.looseObject({ set: blank, isChained: off });
const reply = z.looseObject({
    id: z.number(),
    icon: z.optional(z.string()),
    showLabel: off,
    label: blank,
    title: blank,
    message: blank,
    contextList: z._default(z.array(context), []),
    preventAutoExecute: on,
    isHidden: off,
    executeOnStartup: off,
    executeOnUser: off,
    executeOnAi: off,
    executeOnChatChange: off,
    executeOnGroupMemberDraft: off,
    executeOnNewChat: off,
    executeBeforeGeneration: off,
    automationId: blank,
});
const setSchema = z.looseObject({
    version: z.literal(2),
    name: z.string(),
    disableSend: off,
    placeBeforeInput: off,
    injectInput: off,
    color: z._default(z.string(), 'transparent'),
    onlyBorderColor: off,
    qrList: z.array(reply),
    idIndex: z._default(z.number(), 0),
});

export type QuickReply = z.output<typeof reply>;
export type QuickReplySet = z.output<typeof setSchema>;
export type QuickReplyAction = { set: QuickReplySet; reply: QuickReply; message?: string };

// /qr-get has a stable JSON representation even when a file contains extra fields.
const properties = z.object({ ...reply.shape, contextList: z.array(z.object(context.shape)) });
export function replyJson(value: QuickReply) {
    return JSON.stringify(properties.parse(value));
}

export function newSet(name: string) {
    return setSchema.parse({ version: 2, name, qrList: [] });
}

export function newReply(id: number) {
    return reply.parse({ id });
}

export function addReply(set: QuickReplySet) {
    // The old editor advances twice. Scripts can refer to these IDs by number.
    set.idIndex = set.qrList.reduce((max, qr) => Math.max(max, qr.id), set.idIndex) + 2;
    const qr = newReply(set.idIndex);
    set.qrList.push(qr);
    return qr;
}

// The bundled Default and older user sets still use slots. Convert only in memory until edited.
export function parseSet(value: unknown): QuickReplySet {
    const { quickReplySlots, quickActionEnabled, placeBeforeInputEnabled, AutoInputInject, ...rest } = fields(value);
    if (!rest.name) throw new Error('Missing Quick Reply set name.');
    if (rest.version === 2 || !Array.isArray(quickReplySlots)) return setSchema.parse(value);
    return setSchema.parse({
        ...rest,
        version: 2,
        disableSend: quickActionEnabled ?? false,
        placeBeforeInput: placeBeforeInputEnabled ?? false,
        injectInput: AutoInputInject ?? false,
        qrList: quickReplySlots.map((raw, index) => {
            const {
                mes,
                hidden,
                contextMenu,
                autoExecute_appStartup,
                autoExecute_userMessage,
                autoExecute_botMessage,
                autoExecute_chatLoad,
                autoExecute_groupMemberDraft,
                autoExecute_newChat,
                autoExecute_beforeGeneration,
                ...slot
            } = fields(raw);
            return {
                ...slot,
                id: index + 1,
                label: slot.label ?? '',
                title: slot.title ?? '',
                message: mes ?? '',
                isHidden: hidden ?? false,
                executeOnStartup: autoExecute_appStartup ?? false,
                executeOnUser: autoExecute_userMessage ?? false,
                executeOnAi: autoExecute_botMessage ?? false,
                executeOnChatChange: autoExecute_chatLoad ?? false,
                executeOnGroupMemberDraft: autoExecute_groupMemberDraft ?? false,
                executeOnNewChat: autoExecute_newChat ?? false,
                executeBeforeGeneration: autoExecute_beforeGeneration ?? false,
                automationId: slot.automationId ?? '',
                contextList: Array.isArray(contextMenu)
                    ? contextMenu.map((link) => {
                          const { preset, chain, ...options } = fields(link);
                          return { ...options, set: preset, isChained: chain };
                      })
                    : [],
            };
        }),
    });
}

export function readQuickReplies(values: unknown[]) {
    return values.flatMap((value) => {
        try {
            return [parseSet(value)];
        } catch {
            // A malformed file must not block opening settings or the other sets.
            return [];
        }
    });
}

const config = z.looseObject({
    setList: z._default(z.array(z.looseObject({ set: z.string(), isVisible: on })), []),
});
const preferences = z.looseObject({
    isEnabled: off,
    isCombined: off,
    config,
    characterConfigs: z._default(z.record(z.string(), config), {}),
});
export type QuickReplyConfig = z.output<typeof config>;
export type QuickReplySettings = z.output<typeof preferences>;
export type QuickReplyScope = 'global' | 'chat' | 'character';

export function quickSettings(saved: Settings): QuickReplySettings {
    const extensions = fields(saved.extension_settings);
    const legacy = fields(extensions.quickReply);
    const set = string(legacy.selectedPreset ?? legacy.name ?? 'Default');
    const value = extensions.quickReplyV2 ?? {
        isEnabled: legacy.quickReplyEnabled,
        config: { setList: [{ set, isVisible: true }] },
    };
    return preferences.safeParse(value).data ?? preferences.parse({ config: {} });
}

export function quickExtension(saved: Settings) {
    const disabled = fields(saved.extension_settings).disabledExtensions;
    return !Array.isArray(disabled) || !disabled.includes('quick-reply');
}

export function quickEnabled(saved: Settings) {
    return quickExtension(saved) && quickSettings(saved).isEnabled;
}

export function withQuickSettings(saved: Settings, settings: QuickReplySettings): Settings {
    const extensions = fields(saved.extension_settings);
    if (extensions.quickReplyV2 != null && !preferences.safeParse(extensions.quickReplyV2).success)
        throw new Error('Cannot replace unreadable Quick Reply settings.');
    return { ...saved, extension_settings: { ...extensions, quickReplyV2: settings } };
}

export function chatConfig(chat?: ChatSession, strict = false): QuickReplyConfig {
    const parsed = config.safeParse(chat?.metadata?.quickReply ?? {});
    if (!parsed.success && strict) throw new Error('Cannot replace unreadable Quick Reply links in this chat.');
    return parsed.data ?? { setList: [] };
}

export function activeSets(connection: Connection, chat?: ChatSession, avatar?: string) {
    const { config, characterConfigs } = quickSettings(connection.settings ?? {});
    const character = avatar && !chat?.group ? characterConfigs[avatar] : undefined;
    const links = [...config.setList, ...chatConfig(chat).setList, ...(character?.setList ?? [])];
    return links.flatMap((link) => {
        const set = connection.quickReplies.find((item) => item.name === link.set);
        return set ? [{ set, isVisible: link.isVisible }] : [];
    });
}

export function saveSet(connection: Connection, set: QuickReplySet, previous?: QuickReplySet) {
    return changeSet(connection, set.name, previous, setSchema.parse(set));
}

export function deleteSet(connection: Connection, set: QuickReplySet) {
    return changeSet(connection, set.name, set);
}

async function changeSet(connection: Connection, name: string, previous?: QuickReplySet, next?: QuickReplySet) {
    // The server strips punctuation from the filename, but keeps it in the set's name and links.
    const file = sanitize(name + '.json');
    if (!name.trim() || !file.endsWith('.json') || file === '.json')
        throw new Error('Choose a shorter file name without special characters.');
    async function update() {
        // The routes replace the whole file by name. Check the latest copy before writing.
        const { quickReplyPresets } = await api('POST /api/settings/get', {});
        const matches = quickReplyPresets.filter((value) => {
            const existing = sanitize(String(fields(value).name ?? '') + '.json');
            return previous ? existing === file : existing.toLowerCase() === file.toLowerCase();
        });
        if (previous) {
            if (
                previous.name !== name ||
                matches.length !== 1 ||
                JSON.stringify(parseSet(matches[0])) !== JSON.stringify(previous)
            )
                throw new Error('This Quick Reply set changed elsewhere. Reload before editing it.');
        } else if (matches.length) {
            throw new Error('A Quick Reply set already has that name.');
        }
        if (next) await api('POST /api/quick-replies/save', { body: next });
        else await api('POST /api/quick-replies/delete', { body: { name } });

        const list = [...connection.quickReplies];
        const index = list.findIndex((item) => item.name === name);
        if (next) {
            if (index >= 0) list[index] = next;
            else {
                const before = list.findIndex((item) => item.name.localeCompare(name) > 0);
                list.splice(before < 0 ? list.length : before, 0, next);
            }
        } else if (index >= 0) list.splice(index, 1);
        connection.quickReplies = list;
    }
    return navigator.locks ? navigator.locks.request('quick-replies', update) : update();
}
