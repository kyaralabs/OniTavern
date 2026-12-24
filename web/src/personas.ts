import { toast } from 'svelte-sonner';
import { personaDataSchema, type PersonaData, type Settings } from '../../shared/contracts/settings.ts';
import type { Target } from './chat.ts';
import type { Connection } from './connection.svelte.ts';
import { string } from './fields.ts';
import { listAvatars } from './persona-images.ts';

export type Descriptor = PersonaData['persona_descriptions'][string];
type Link = NonNullable<Descriptor['connections']>[number];
export type ChoosePersona = (ids: string[], data: PersonaData, signal: AbortSignal) => Promise<string>;

export function savedPersonas(settings: Settings) {
    const power = settings.power_user;
    return personaDataSchema.parse({
        personas: power?.personas ?? {},
        persona_descriptions: power?.persona_descriptions ?? {},
        default_persona: power?.default_persona,
    });
}

// Show the old flat profile in the editor without claiming its picture for
// purposes of a restore. Only an explicit profile edit should save it.
export function library(settings: Settings) {
    const data = savedPersonas(settings);
    const current = string(settings.user_avatar) || 'user-default.png';
    if (!Object.keys(data.personas).length) {
        const power = settings.power_user;
        data.personas[current] = string(settings.username) || 'User';
        data.persona_descriptions[current] ??= {
            description: string(power?.persona_description),
            position: Number(power?.persona_description_position ?? 0),
            depth: Number(power?.persona_description_depth ?? 2),
            role: Number(power?.persona_description_role ?? 0),
            lorebook: string(power?.persona_description_lorebook),
        };
    }
    return data;
}

export function linkFor(target?: Target): Link | undefined {
    if (target?.group) return { type: 'group', id: target.group };
    if (target?.avatar) return { type: 'character', id: target.avatar };
}

export function connected(descriptor: Descriptor, link: Link) {
    return descriptor.connections?.some((item) => matches(item, link)) ?? false;
}

export function matches(item: Link, link: Link) {
    return item.type === link.type && String(item.id) === String(link.id);
}

export function bindPersona(data: PersonaData, id: string, link: Link, enabled: boolean, multiple: boolean) {
    for (const [key, profile] of Object.entries(data.persona_descriptions)) {
        if (key !== id && (!enabled || multiple)) continue;
        if (profile.connections) profile.connections = profile.connections.filter((item) => !matches(item, link));
    }
    if (enabled) (data.persona_descriptions[id].connections ??= []).push(link);
}

// Activate only on a switch or an edit of this profile. Existing chats can have
// an active description that intentionally differs from the stored descriptor.
export function personaSettings(base: Settings, data: PersonaData, active?: string): Settings {
    const power = { ...base.power_user, ...data };
    if (!active) return { ...base, power_user: power };
    // A standalone image changes only the picture, as on the current page.
    if (!data.personas[active]) return { ...base, user_avatar: active, power_user: power };
    const profile = data.persona_descriptions[active];
    return {
        ...base,
        username: data.personas[active],
        user_avatar: active,
        power_user: {
            ...power,
            persona_description: profile?.description ?? '',
            persona_description_position: profile?.position ?? 0,
            persona_description_depth: profile?.depth ?? 2,
            persona_description_role: profile?.role ?? 0,
            persona_description_lorebook: profile?.lorebook ?? '',
        },
    };
}

export async function resolvePersona(
    connection: Connection,
    target: Target,
    locked: string,
    choose: ChoosePersona,
    signal: AbortSignal,
) {
    await connection.loading;
    await connection.pending;
    signal.throwIfAborted();
    const settings = connection.settings;
    if (!settings || connection.stale) throw new Error('Reload settings before choosing a persona.');
    const power = settings.power_user;
    if (!locked && !power?.default_persona && !power?.persona_descriptions) return;
    const data = library(settings);
    const link = linkFor(target);
    const ids = link
        ? Object.keys(data.persona_descriptions).filter((id) => connected(data.persona_descriptions[id], link))
        : [];
    if (!locked && !ids.length && !data.default_persona) return;
    const avatars = await listAvatars(signal);
    const valid = (id: string) => avatars.includes(id) && !!data.personas[id];
    let id = valid(locked) ? locked : '';
    if (!id) {
        const choices = ids.filter(valid);
        id =
            choices.length > 1 && power?.persona_allow_multi_connections
                ? await choose(choices, data, signal)
                : choices[0];
    }
    if (!id && data.default_persona && valid(data.default_persona)) id = data.default_persona;
    signal.throwIfAborted();
    if (!id && !avatars.includes(connection.userAvatar)) id = avatars.find(valid) ?? '';
    const switched = !!id && id !== connection.userAvatar;
    if (switched) {
        if (!(await connection.savePreferences(settings, personaSettings(settings, data, id)))) {
            throw new Error('Could not switch personas.');
        }
        signal.throwIfAborted();
        if (power?.persona_show_notifications !== false) toast.info('Now writing as ' + data.personas[id]);
    }
    const lock = id && power?.persona_auto_lock ? id : valid(locked) ? locked : '';
    return { previousName: switched ? string(settings.username) : undefined, lock };
}
