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

/** @type {(a: {order?: number | string}, b: {order?: number | string}) => number} */
export const byWorldInfoOrder = (a, b) => Number(b.order) - Number(a.order);

/**
 * @typedef {object} ActivatedEntry
 * @property {number} [uid]
 * @property {number | string} [order]
 * @property {number} [position]
 * @property {string} content
 * @property {number} [depth]
 * @property {number} [role]
 * @property {string} [outletName]
 */

/**
 * Assemble already activated lore without changing the order used by timed effects and Quick Replies.
 * @param {ActivatedEntry[]} entries
 * @param {number} systemRole Default role for a depth entry.
 * @param {(text: string, depth: number | null) => string} [applyRegex] Prompt-only text processing.
 */
export function buildWorldInfoPrompt(entries, systemRole, applyRegex = (text) => text) {
    const before = [];
    const after = [];
    const worldInfoExamples = [];
    const anBefore = [];
    const anAfter = [];
    /** @type {{depth: number | undefined, role: number, entries: string[]}[]} */
    const worldInfoDepth = [];
    /** @type {Record<string, string[]>} */
    const outletEntries = {};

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

/**
 * @param {string} note
 * @param {ReturnType<typeof buildWorldInfoPrompt>} prompt
 */
export function addWorldInfoToAuthorsNote(note, { anBefore, anAfter }) {
    return `${anBefore.join('\n')}\n${note}\n${anAfter.join('\n')}`.replace(/(^\n)|(\n$)/g, '');
}
