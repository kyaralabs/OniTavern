import type { z } from 'zod';
import { chatRow, type Reply } from '../../shared/contracts/responses.ts';
import { api } from './api.ts';

export type RecentChat = Reply<'POST /api/chats/recent'>[number];
export type ChatRows = Reply<'POST /api/chats/group/get'>;
export type Target = { file: string; avatar?: string; group?: string };

export function chatLink(chat: RecentChat) {
    const params = new URLSearchParams({ file: chat.file_id });
    if (chat.group != null) params.set('group', String(chat.group));
    else params.set('avatar', chat.avatar ?? '');
    return '#chat?' + params;
}

export function chatTarget(query: string): Target | undefined {
    const params = new URLSearchParams(query);
    const file = params.get('file');
    if (!file) return;
    const group = params.get('group');
    if (group) return { file, group };
    const avatar = params.get('avatar');
    if (avatar !== null) return { file, avatar };
}

export function ownerName(avatar?: string, group?: string | number) {
    return group != null ? 'Group chat' : avatar?.replace(/\.png$/, '').replace(/^default_/, '') || 'Chat';
}

export async function loadChat(target: Target, signal: AbortSignal) {
    const rows = target.group
        ? await api('POST /api/chats/group/get', { body: { id: target.file }, signal })
        : await api('POST /api/chats/get', {
              body: { avatar_url: target.avatar ?? '', file_name: target.file },
              signal,
          });
    if (!Array.isArray(rows) || !rows.length) throw new Error('Chat unavailable');

    // Old group logs can start directly with a message. Never discard that first turn.
    const first = rows[0];
    const hasHeader =
        !('mes' in first) && ('chat_metadata' in first || 'character_name' in first || 'user_name' in first);
    const header = hasHeader ? chatRow.safeParse(first).data : undefined;
    const character = header?.character_name;
    const name =
        !target.group && character && character !== 'unused' ? character : ownerName(target.avatar, target.group);
    return { name, messages: hasHeader ? rows.slice(1) : rows };
}

export function portrait(avatar: string, user = false) {
    return (user ? '/User%20Avatars/' : '/characters/') + encodeURIComponent(avatar);
}

export function messagePortrait(row: z.output<typeof chatRow>, target: Target, userAvatar: string) {
    const forced = row.force_avatar;
    if (forced?.startsWith('/thumbnail?type=persona&file=')) return forced;
    if (forced && /^\/?(?:User(?:%20| )Avatars|characters|img)\//i.test(forced)) {
        return '/' + forced.replace(/^\//, '');
    }
    if (row.is_user) return portrait(userAvatar, true);
    const character = row.original_avatar || target.avatar;
    return character ? portrait(character) : undefined;
}

// Older JSONL exports use UTC filenames or a local date such as "June 2, 2025 8:01am".
export function chatDate(value: string | number | null | undefined) {
    if (value == null || value === '') return;
    const stamp = /^(\d{4})-(\d+)-(\d+)@(\d+)h(\d+)m(\d+)s(?:(\d+)ms)?$/.exec(String(value).replaceAll(' ', ''));
    const date = stamp
        ? new Date(Date.UTC(+stamp[1], +stamp[2] - 1, +stamp[3], +stamp[4], +stamp[5], +stamp[6], +(stamp[7] || 0)))
        : new Date(
              typeof value === 'number' || /^\d+$/.test(value)
                  ? Number(value)
                  : value.replace(/(\d)([ap]m)$/i, '$1 $2'),
          );
    if (Number.isFinite(date.getTime())) return date;
}
