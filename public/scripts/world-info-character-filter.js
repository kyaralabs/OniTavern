/** @typedef {{type: string, name: string, state: string}} FilterItem */
export const filterStates = ['oneOf', 'required', 'excluded'];

export function isFilterItem(item) {
    return (
        ['character', 'tag', 'persona'].includes(item?.type) &&
        typeof item.name === 'string' &&
        filterStates.includes(item.state)
    );
}

// Some pre-release arrays used a boolean instead of a state.
function itemState({ state, exclude }) {
    return state ?? (exclude ? 'excluded' : 'oneOf');
}

/** Read the filter for the editor and /getentryfield without changing the saved book. @returns {FilterItem[]} */
export function filterItems(filter) {
    if (Array.isArray(filter)) {
        return filter.map((item) => (item.state ? item : { type: item.type, name: item.name, state: itemState(item) }));
    }

    const names = Array.isArray(filter?.names) ? filter.names : [];
    const tags = Array.isArray(filter?.tags) ? filter.tags : [];
    const state = filter?.isExclude ? 'excluded' : 'oneOf';
    // The old include list required a match in each nonempty group. One group can still hold alternatives.
    const both = !filter?.isExclude && names.length && tags.length;
    return [
        ...names.map((name) => ({ type: 'character', name, state: both && names.length === 1 ? 'required' : state })),
        ...tags.map((name) => ({ type: 'tag', name, state: both && names.length > 1 ? 'required' : state })),
    ];
}

export function matchesCharacterFilter(filter, character, tags, persona = '') {
    if (!Array.isArray(filter)) {
        // With several choices in both groups, 1.19's (A or B) and (C or D) cannot be expressed in one 1.20 array.
        const hasName = filter.names?.length && filter.names.includes(character);
        // A neutral chat has no tag map entry. 1.19 checked tags only if the list existed, even when empty.
        const checkTags = filter.tags?.length && Array.isArray(tags);
        const hasTag = checkTags && tags.some((tag) => filter.tags.includes(tag));
        return filter.isExclude ? !hasName && !hasTag : (!filter.names?.length || hasName) && (!checkTags || hasTag);
    }

    let hasAlternatives = false;
    let matchedAlternative = false;
    for (const item of filter) {
        const match =
            (item.type === 'character' && character && character === item.name) ||
            (item.type === 'tag' && tags?.includes(item.name)) ||
            (item.type === 'persona' && persona && persona === item.name);
        switch (itemState(item)) {
            case 'excluded':
                if (match) return false;
                break;
            case 'required':
                if (!match) return false;
                break;
            case 'oneOf':
                hasAlternatives = true;
                matchedAlternative ||= Boolean(match);
                break;
        }
    }
    return !hasAlternatives || matchedAlternative;
}

// Old scripts may set the global exclusion flag before adding the first name.
export function updateLegacyFilter(filter, field, value) {
    if (!Array.isArray(filter) || !filter.length) {
        return { isExclude: false, names: [], tags: [], ...filter, [field]: value };
    }

    const items = filterItems(filter);
    if (field === 'isExclude') {
        return items.map((item) => ({ ...item, state: value ? 'excluded' : 'oneOf' }));
    }

    const type = field === 'names' ? 'character' : 'tag';
    const state = items.every((item) => item.state === 'excluded') ? 'excluded' : 'oneOf';
    const remaining = items.filter((item) => item.type !== type || value.includes(item.name));
    for (const name of value) {
        if (!remaining.some((item) => item.type === type && item.name === name)) {
            remaining.push({ type, name, state });
        }
    }
    return remaining;
}
