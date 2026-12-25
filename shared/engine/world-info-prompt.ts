export const DEFAULT_DEPTH = 4;

export const world_info_position = {
    before: 0,
    after: 1,
    ANTop: 2,
    ANBottom: 3,
    atDepth: 4,
    EMTop: 5,
    EMBottom: 6,
    outlet: 7,
};

export const wi_anchor_position = {
    before: 0,
    after: 1,
};

export const byWorldInfoOrder: (a: { order?: number | string }, b: { order?: number | string }) => number = (a, b) =>
    Number(b.order) - Number(a.order);

export type ActivatedEntry = {
    uid?: number;
    order?: number | string;
    position?: number;
    content: string;
    depth?: number;
    role?: number;
    outletName?: string;
};

/**
 * Assemble already activated lore without changing the order used by timed effects and Quick Replies.
 * @param systemRole Default role for a depth entry.
 * @param applyRegex Prompt-only text processing.
 */
export function buildWorldInfoPrompt(
    entries: ActivatedEntry[],
    systemRole: number,
    applyRegex: (text: string, depth: number | null) => string = (text) => text,
) {
    const before = [];
    const after = [];
    const worldInfoExamples = [];
    const anBefore = [];
    const anAfter = [];

    const worldInfoDepth: { depth: number | undefined; role: number; entries: string[] }[] = [];

    const outletEntries: Record<string, string[]> = {};

    // Prepending reverses the order within each position, including ties.
    for (const entry of entries.toSorted(byWorldInfoOrder)) {
        const depth = entry.position === world_info_position.atDepth ? (entry.depth ?? DEFAULT_DEPTH) : null;
        const content = applyRegex(entry.content, depth);
        if (!content) {
            continue;
        }

        switch (entry.position ?? world_info_position.before) {
            case world_info_position.before:
                before.unshift(content);
                break;
            case world_info_position.after:
                after.unshift(content);
                break;
            case world_info_position.EMTop:
                worldInfoExamples.unshift({ position: wi_anchor_position.before, content });
                break;
            case world_info_position.EMBottom:
                worldInfoExamples.unshift({ position: wi_anchor_position.after, content });
                break;
            case world_info_position.ANTop:
                anBefore.unshift(content);
                break;
            case world_info_position.ANBottom:
                anAfter.unshift(content);
                break;
            case world_info_position.atDepth: {
                const role = entry.role ?? systemRole;
                const group = worldInfoDepth.find((item) => item.depth === depth && item.role === role);
                if (group) {
                    group.entries.unshift(content);
                } else {
                    worldInfoDepth.push({ depth: entry.depth, entries: [content], role });
                }
                break;
            }
            case world_info_position.outlet: {
                const name = entry.outletName;
                if (!name) {
                    console.warn(`[WI] Entry ${entry.uid} has position 'outlet' but no outlet name. Skipping.`);
                } else if (Array.isArray(outletEntries[name])) {
                    outletEntries[name].unshift(content);
                } else {
                    outletEntries[name] = [content];
                }
                break;
            }
        }
    }

    const worldInfoBefore = before.join('\n');
    const worldInfoAfter = after.join('\n');
    return {
        worldInfoString: worldInfoBefore + worldInfoAfter,
        worldInfoBefore,
        worldInfoAfter,
        worldInfoExamples,
        worldInfoDepth,
        anBefore,
        anAfter,
        outletEntries,
    };
}

export function addWorldInfoToAuthorsNote(
    note: string,
    { anBefore, anAfter }: ReturnType<typeof buildWorldInfoPrompt>,
) {
    return `${anBefore.join('\n')}\n${note}\n${anAfter.join('\n')}`.replace(/(^\n)|(\n$)/g, '');
}
