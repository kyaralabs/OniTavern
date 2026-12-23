import { SvelteMap } from 'svelte/reactivity';
import { groupDetails, type Reply } from '../../shared/contracts/responses.ts';
import { api } from './api.ts';
import { attachmentUrl } from './attachments.ts';
import { listCharacters } from './characters.ts';

export type Group = Reply<'POST /api/groups/create'>;
export type Cards = Awaited<ReturnType<typeof listCharacters>>;
export const groupNames = new SvelteMap<string, string>();

export function groupName(group: Group) {
    return group.name || 'Group ' + group.id;
}

export function groupPhoto(url: Group['avatar_url']) {
    // The old editor saves its placeholder as if it were a custom image.
    return url && url !== 'img/ai4.png' ? attachmentUrl(url) : undefined;
}

export function enabled(flag: Group['fav']) {
    return flag === true || flag === 'true' || flag === 1 || flag === '1';
}

export async function listGroups(signal?: AbortSignal, cards?: Cards): Promise<Group[]> {
    const rows = await api('POST /api/groups/all', { signal });
    const groups = rows.filter((group): group is Group => groupDetails.safeParse(group).success);

    // Before groups had separate chats, they stored character names instead of filenames.
    // Keep unavailable members visible in the editor so they can be repaired or removed.
    for (const group of groups) {
        if (group.chat_id == null) {
            cards ??= await listCharacters(signal ?? new AbortController().signal);
            const resolve = (name: string) => cards?.find((card) => card.name === name)?.avatar ?? name;
            group.members = [...new Set(group.members?.map(resolve))];
            if (group.disabled_members) group.disabled_members = [...new Set(group.disabled_members.map(resolve))];
            group.chat_id = group.id;
        }
        group.chats ??= [group.chat_id];
    }

    signal?.throwIfAborted();
    const ids = new Set(groups.map((group) => String(group.id)));
    for (const id of groupNames.keys()) if (!ids.has(id)) groupNames.delete(id);
    for (const group of groups) groupNames.set(String(group.id), groupName(group));
    return groups;
}

export async function getGroup(id: string, signal?: AbortSignal) {
    const group = (await listGroups(signal)).find((item) => String(item.id) === id);
    if (!group) throw new Error('Could not find or read the group.');
    return group;
}

// /all adds file statistics. They never belong in the group file.
function stored(group: Group) {
    const body = { ...group };
    delete body.date_added;
    delete body.create_date;
    delete body.date_last_chat;
    delete body.chat_size;
    return body;
}

async function checkGroup(group: Group) {
    const groups = await listGroups();
    const latest = groups.find((item) => String(item.id) === String(group.id));
    if (!latest || JSON.stringify(stored(latest)) !== JSON.stringify(stored(group))) {
        throw new Error('This group changed. Reopen it before making changes.');
    }
    return groups;
}

export async function saveGroup(group: Group, original: Group) {
    await checkGroup(original);
    await api('POST /api/groups/edit', { body: stored(group) });
    groupNames.set(String(group.id), groupName(group));
}

export async function deleteGroup(group: Group) {
    const groups = await checkGroup(group);
    const chats = new Set(group.chats?.map(String));
    if (
        groups.some(
            (other) => String(other.id) !== String(group.id) && other.chats?.some((file) => chats.has(String(file))),
        )
    ) {
        throw new Error('Another group uses one of these chats. Deleting the group would also delete that chat.');
    }
    await api('POST /api/groups/delete', { body: { id: group.id } });
    groupNames.delete(String(group.id));
}

export function groupFields(group?: Group) {
    return {
        name: group?.name ?? '',
        members: [...(group?.members ?? [])],
        disabled_members: [...(group?.disabled_members ?? [])],
        avatar_url: group?.avatar_url ?? '',
        fav: enabled(group?.fav),
        activation_strategy: Number(group?.activation_strategy ?? 0),
        generation_mode: Number(group?.generation_mode ?? 0),
        allow_self_responses: enabled(group?.allow_self_responses),
        generation_mode_join_prefix: group?.generation_mode_join_prefix ?? '',
        generation_mode_join_suffix: group?.generation_mode_join_suffix ?? '',
        hideMutedSprites: enabled(group?.hideMutedSprites),
        auto_mode_delay: Number(group?.auto_mode_delay ?? 5),
    };
}

type Fields = ReturnType<typeof groupFields>;

export async function writeGroup(group: Group | undefined, fields: Fields) {
    if (!group) {
        const created = await api('POST /api/groups/create', { body: fields });
        groupNames.set(String(created.id), groupName(created));
        return created;
    }
    // A rename must not convert unrelated string flags, fill in missing fields or drop extensions.
    const original = groupFields(group);
    const changes = Object.entries(fields).filter(
        ([key, value]) => JSON.stringify(original[key as keyof Fields]) !== JSON.stringify(value),
    );
    const edited = { ...group, ...Object.fromEntries(changes) };
    await saveGroup(edited, group);
    return edited;
}

export async function uploadPortrait(file: File, group?: Group) {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not resize the picture.');
    const image = await createImageBitmap(file);
    const scale = Math.min(300 / image.width, 300 / image.height, 1);
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const body = {
        image: canvas.toDataURL('image/jpeg').split(',')[1],
        format: 'jpg',
        ch_name: String(group?.id ?? ''),
    };
    return (await api('POST /api/images/upload', { body })).path;
}
