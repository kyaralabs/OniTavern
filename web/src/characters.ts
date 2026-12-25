import { SvelteMap } from 'svelte/reactivity';
import type { Reply } from '../../shared/contracts/responses.ts';
import { api } from './api.ts';

export type Character = Extract<Reply<'POST /api/characters/get'>, { avatar: string }>;

// Refresh the prepared prompt and portraits without reloading the chat or replacing a draft.
export const editedCards = new SvelteMap<string, number>();
export const cardNames = new SvelteMap<string, string>();

export function listCharacters(signal: AbortSignal) {
    return api('POST /api/characters/all', { query: { compact: 'true' }, signal });
}

export async function getCharacter(avatar: string, signal?: AbortSignal) {
    const card = await api('POST /api/characters/get', { body: { avatar_url: avatar }, signal });
    if (!('avatar' in card)) throw new Error('Could not read the character.');
    cardNames.set(avatar, card.name);
    return card;
}

export async function updateCharacter(
    card: Character,
    change: { chat: string } | { fav: boolean } | { regex_scripts: unknown[] } | { world: string },
) {
    // The PNG writer adds a V3 chunk even to a V1 card. Carry over the server's conversion once
    // or the next read will treat the old top-level fields as a modern card with no data.
    const data =
        typeof card.json_data === 'string' && JSON.parse(card.json_data).spec === undefined ? card.data : undefined;
    const patch =
        'chat' in change
            ? { ...change, data }
            : { ...('fav' in change && change), data: { ...data, extensions: { ...data?.extensions, ...change } } };
    // A single-item bulk update keeps the selector out of the stored card.
    const result = await api('POST /api/characters/merge-attributes', {
        body: { avatars: [card.avatar], data: patch },
    });
    if (result === 'OK' || !result.updated.includes(card.avatar)) throw new Error('Could not save the character.');
}
