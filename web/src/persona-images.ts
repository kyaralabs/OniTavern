import { api, fetchAttachment } from './api.ts';
import { portrait } from './chat.ts';

export function listAvatars(signal?: AbortSignal) {
    return api('POST /api/avatars/get', { signal });
}

export async function uploadAvatar(image: Blob, overwrite?: string) {
    const body = new FormData();
    body.set('avatar', image, 'avatar.png');
    if (overwrite) body.set('overwrite_name', overwrite);
    return (await api('POST /api/avatars/upload', { body })).path;
}

export async function deleteAvatar(avatar: string) {
    await api('POST /api/avatars/delete', { body: { avatar } });
}

export async function avatarImage(avatar?: string) {
    const url = new URL(avatar ? portrait(avatar, true) : '/img/user-default.png', location.origin);
    // A replacement keeps the same name. Duplicate the latest picture even if the old one is cached.
    if (avatar) url.searchParams.set('v', String(Date.now()));
    return (await fetchAttachment(url.href)).blob();
}
