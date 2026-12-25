import type { ChatRows } from './chat.ts';
import { getCharacter, type Character } from './characters.ts';
import { enabled as isEnabled, getGroup } from './groups.ts';
import { fields, string } from './fields.ts';
import type { GenerationType } from './solo-prompt.ts';
import type { GroupContext } from './solo.ts';

export async function groupContext(id: string, signal?: AbortSignal): Promise<GroupContext> {
    const group = await getGroup(id, signal);
    // A deleted card can still be in the saved roster. A failed lookup must not
    // silently change the group prompt if the card is only temporarily unavailable.
    const cards = await Promise.all(
        [...new Set(group.members ?? [])].map(async (avatar) => {
            try {
                return await getCharacter(avatar, signal);
            } catch (error) {
                if (error instanceof Error && error.cause === 404) return undefined;
                throw error;
            }
        }),
    );
    const members = cards.filter((card) => card !== undefined);
    if (!members.length) throw new Error('Add a character to this group to start chatting.');
    return { group, members };
}

function random(cards: Character[]) {
    return cards.length ? [cards[Math.floor(Math.random() * cards.length)]] : [];
}

function words(text: string): string[] {
    return text.toLowerCase().match(/\b\w+\b/g) ?? [];
}

// Regenerate the last batch, keeping earlier rounds and any hidden boundary intact.
export function groupStart(messages: ChatRows) {
    const generation = fields(messages.at(-1)?.extra).gen_id;
    let start = messages.length;
    while (start) {
        const row = messages[start - 1];
        const id = fields(row.extra).gen_id;
        if (row.is_user || row.is_system || (generation && id && generation !== id)) break;
        start--;
    }
    return start;
}

export function speakers(
    { group, members }: GroupContext,
    history: ChatRows,
    type: GenerationType,
    input: string,
    forced?: string,
) {
    const last = history.at(-1);
    if (forced) return members.filter((m) => m.avatar === forced);
    if (type === 'impersonate') return random(members);
    if (type === 'swipe' || type === 'continue' || type === 'quiet') {
        const quiet = type === 'quiet';
        if (quiet && !last) return members.slice(0, 1);
        const speaker =
            last?.is_user || (!quiet && last?.is_system) || fields(last?.extra).type === 'narrator'
                ? [...history]
                      .reverse()
                      .find(
                          (row) =>
                              !row.is_user &&
                              (quiet || !row.is_system) &&
                              fields(row.extra).type !== 'narrator' &&
                              row.original_avatar,
                      )
                : last;
        if (!speaker) return random(members);
        const card = members.find((m) =>
            speaker.original_avatar ? m.avatar === speaker.original_avatar : m.name === speaker.name,
        );
        if (!card && quiet) return members.slice(0, 1);
        if (!card) throw new Error('Add the previous speaker back to the group to continue.');
        return [card];
    }
    const enabled = members.filter((m) => !group.disabled_members?.includes(m.avatar));
    switch (Number(group.activation_strategy ?? 0)) {
        case 1:
            return enabled;
        case 2:
            return input ? [] : random(enabled);
        case 3: {
            const spoken = new Set<string>();
            for (let i = history.length - 1; !input && i >= 0; i--) {
                const row = history[i];
                if (row.is_user) break;
                if (!row.is_system && fields(row.extra).type !== 'narrator') spoken.add(string(row.original_avatar));
            }
            const pool = enabled.filter((m) => !spoken.has(m.avatar));
            return random(
                pool.length
                    ? pool
                    : enabled.filter(
                          (m) => enabled.length === 1 || last?.is_user || m.avatar !== last?.original_avatar,
                      ),
            );
        }
    }

    // Natural order puts mentioned speakers first. Other members roll once in shuffled order.
    const banned = !input && !isEnabled(group.allow_self_responses) && !last?.is_user ? last?.name : undefined;
    const eligible = enabled.filter((m) => m.name !== banned);
    const selected = new Set<Character>();
    for (const word of words(input || (!last?.is_system ? string(last?.mes) : ''))) {
        const card = eligible.find((m) => words(m.name).includes(word));
        if (card) selected.add(card);
    }
    const chatty: Character[] = [];
    for (let i = enabled.length; i > 0; i--) {
        const j = Math.floor(Math.random() * i);
        [enabled[i - 1], enabled[j]] = [enabled[j], enabled[i - 1]];
    }
    for (const member of enabled) {
        if (member.name === banned) continue;
        const chance = Number(member.talkativeness);
        const talk = Number.isNaN(chance) ? 0.5 : chance;
        if (talk >= Math.random()) selected.add(member);
        if (talk > 0) chatty.push(member);
    }
    return selected.size ? [...selected] : random(chatty.length ? chatty : enabled);
}

export function speakerFields(card: Character) {
    return {
        original_avatar: card.avatar,
        force_avatar: '/thumbnail?type=avatar&file=' + encodeURIComponent(card.avatar),
    };
}
