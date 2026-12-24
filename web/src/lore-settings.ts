import { world_info_insertion_strategy } from '#shared/world-info-entries.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fields, type Fields } from './fields.ts';

// Older profiles store the same keys at the root. Keep that layout on save.
export function withLoreSettings(saved: Settings, changes: Fields): Settings {
    return saved.world_info_settings == null
        ? { ...saved, ...changes }
        : { ...saved, world_info_settings: { ...fields(saved.world_info_settings), ...changes } };
}

export function names(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((name) => typeof name === 'string') : [];
}

function links(saved: Settings) {
    return fields(fields(saved.world_info_settings ?? saved).world_info);
}

export function globalBooks(saved: Settings) {
    return names(links(saved).globalSelect);
}

export function withGlobalBooks(saved: Settings, globalSelect: string[]) {
    return withLoreSettings(saved, { world_info: { ...links(saved), globalSelect } });
}

function cardLinks(saved: Settings, avatar: string) {
    const name = avatar.replace(/\.png$/, '');
    const { charLore } = links(saved);
    const cards: unknown[] = Array.isArray(charLore) ? [...charLore] : [];
    const index = cards.findIndex((item) => fields(item).name === name);
    return { name, cards, index };
}

export function extraBooks(saved: Settings, avatar: string) {
    const { cards, index } = cardLinks(saved, avatar);
    return names(fields(cards[index]).extraBooks);
}

export function withExtraBooks(saved: Settings, avatar: string, extraBooks: string[]) {
    const { name, cards, index } = cardLinks(saved, avatar);
    if (index < 0) {
        if (!extraBooks.length) return saved;
        cards.push({ name, extraBooks });
    } else {
        const card = fields(cards[index]);
        if (extraBooks.length || Object.keys(card).some((key) => key !== 'name' && key !== 'extraBooks'))
            cards[index] = { ...card, extraBooks };
        else cards.splice(index, 1);
    }
    return withLoreSettings(saved, { world_info: { ...links(saved), charLore: cards } });
}

export function loreSettings(source: Fields) {
    const budget = Number(source.world_info_budget ?? 25);
    return {
        world_info_character_strategy: Number(
            source.world_info_character_strategy ?? world_info_insertion_strategy.character_first,
        ),
        world_info_include_names: Boolean(source.world_info_include_names ?? true),
        world_info_depth: Number(source.world_info_depth ?? 2),
        world_info_min_activations: Number(source.world_info_min_activations ?? 0),
        world_info_min_activations_depth_max: Number(source.world_info_min_activations_depth_max ?? 0),
        world_info_budget: budget > 100 ? 25 : budget,
        world_info_budget_cap: Number(source.world_info_budget_cap ?? 0),
        world_info_max_recursion_steps: Number(source.world_info_max_recursion_steps ?? 0),
        world_info_recursive: Boolean(source.world_info_recursive),
        world_info_overflow_alert: Boolean(source.world_info_overflow_alert),
        world_info_case_sensitive: Boolean(source.world_info_case_sensitive),
        world_info_match_whole_words: Boolean(source.world_info_match_whole_words),
        world_info_use_group_scoring: Boolean(source.world_info_use_group_scoring),
    };
}
