import { world_info_insertion_strategy } from '#shared/world-info-entries.js';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fields, type Fields } from './fields.ts';

// Older profiles store the same keys at the root. Keep that layout on save.
export function withLoreSettings(saved: Settings, changes: Fields): Settings {
    return saved.world_info_settings == null
        ? { ...saved, ...changes }
        : { ...saved, world_info_settings: { ...fields(saved.world_info_settings), ...changes } };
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
