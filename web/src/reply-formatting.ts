import type { Settings } from '../../shared/contracts/settings.ts';
import { fields, string, type Fields } from './fields.ts';

const markers = { prefix: '<think>', suffix: '</think>', separator: '\n' };

export function replyFormatting(settings: Settings) {
    const power = fields(settings.power_user);
    const reasoning = fields(power.reasoning);
    const limit = Number(reasoning.max_additions ?? 1);
    // Older settings could customize the markers before templates had names.
    const custom = Object.entries(markers).some(([key, value]) => reasoning[key] != null && reasoning[key] !== value);
    return {
        collapse_newlines: !!power.collapse_newlines,
        trim_spaces: power.trim_spaces !== false,
        trim_sentences: !!power.trim_sentences,
        markdown_escape_strings: string(power.markdown_escape_strings),
        custom_stopping_strings: string(power.custom_stopping_strings),
        custom_stopping_strings_macro: power.custom_stopping_strings_macro !== false,
        user_prompt_bias: string(power.user_prompt_bias),
        show_user_prompt_bias: power.show_user_prompt_bias !== false,
        reasoning: {
            name: string(reasoning.name ?? (custom ? '' : 'Think XML')),
            prefix: string(reasoning.prefix ?? markers.prefix),
            suffix: string(reasoning.suffix ?? markers.suffix),
            separator: string(reasoning.separator ?? markers.separator),
            auto_parse: !!reasoning.auto_parse,
            add_to_prompts: !!reasoning.add_to_prompts,
            max_additions: Number.isFinite(limit) ? limit : 1,
            auto_expand: !!reasoning.auto_expand,
            show_hidden: !!reasoning.show_hidden,
        },
    };
}

type Formatting = ReturnType<typeof replyFormatting>;

function validStopStrings(text: string) {
    try {
        const values: unknown = JSON.parse(text);
        return Array.isArray(values) && values.every((value) => typeof value === 'string');
    } catch {
        return false;
    }
}

export function formattingProblem(draft: Formatting, original: Formatting) {
    const stops = draft.custom_stopping_strings;
    if (stops !== original.custom_stopping_strings && stops && !validStopStrings(stops)) {
        return 'Stop strings must be a JSON array of strings.';
    }
    const limit = draft.reasoning.max_additions;
    if (limit !== original.reasoning.max_additions && (!Number.isInteger(limit) || limit < 0 || limit > 999)) {
        return 'Use a whole number from 0 to 999 for the maximum reasoning blocks.';
    }
    return '';
}

function changes(draft: Fields, original: Fields) {
    return Object.fromEntries(Object.entries(draft).filter(([key, value]) => value !== original[key]));
}

export function saveReplyFormatting(next: Settings, draft: Formatting, original: Formatting) {
    const { reasoning, ...rest } = draft;
    const power = changes(rest, original);
    const blocks = changes(reasoning, original.reasoning);
    if (Object.keys(blocks).length) power.reasoning = { ...fields(next.power_user?.reasoning), ...blocks };
    if (Object.keys(power).length) next.power_user = { ...next.power_user, ...power };
}
