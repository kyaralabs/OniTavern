import { prefersReducedMotion } from 'svelte/motion';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fields, type Fields } from './fields.ts';

export const defaultTheme = 'Default (Dark) 1.7.1';
export type Theme = Fields & { name: string };

export const colors = {
    main_text_color: ['Text', 'Body', 'rgb(220, 220, 210)'],
    italics_text_color: ['Italics', 'Em', 'rgb(145, 145, 145)'],
    underline_text_color: ['Underline', 'Underline', 'rgb(188, 231, 207)'],
    quote_text_color: ['Quotes and accents', 'Quote', 'rgb(225, 138, 36)'],
    blur_tint_color: ['Panels', 'BlurTint', 'rgb(23, 23, 23)'],
    chat_tint_color: ['Chat', 'ChatTint', 'rgb(23, 23, 23)'],
    user_mes_blur_tint_color: ['Your messages', 'UserMesBlurTint', 'rgba(0, 0, 0, 0.3)'],
    bot_mes_blur_tint_color: ['Replies', 'BotMesBlurTint', 'rgba(60, 60, 60, 0.3)'],
    shadow_color: ['Shadows', 'Shadow', 'rgba(0, 0, 0, 0.5)'],
    border_color: ['Borders', 'Border', 'rgba(0, 0, 0, 0.5)'],
};

// Only these settings travel with a theme. In particular custom_css_enabled
// belongs to the user and must survive applying or importing a theme.
export const defaults = {
    font_scale: 1,
    chat_width: 50,
    blur_strength: 10,
    shadow_width: 2,
    custom_css: '',
    fast_ui_mode: true,
    noShadows: false,
    reduced_motion: false,
    waifuMode: false,
    avatar_style: 0,
    chat_display: 0,
    media_display: 'list',
    toastr_position: 'toast-top-center',
    timer_enabled: true,
    timestamps_enabled: true,
    timestamp_model_icon: false,
    mesIDDisplay_enabled: false,
    message_token_count_enabled: false,
    hideChatAvatars_enabled: false,
    expand_message_actions: false,
    compact_input_area: true,
    show_swipe_num_all_messages: false,
    click_to_edit: false,
    hotswap_enabled: true,
    bogus_folders: false,
    zoomed_avatar_magnification: false,
    enableLabMode: false,
};
const properties = [...Object.keys(defaults), ...Object.keys(colors)];

export function readThemes(values: unknown[]) {
    return values.filter((value): value is Theme => {
        const name = fields(value).name;
        return typeof name === 'string' && !!name.trim();
    });
}

export function applyTheme(settings: Settings, theme: Theme): Settings {
    const power: Fields = { ...settings.power_user, theme: theme.name };
    for (const key of properties) {
        if (theme[key] !== undefined) power[key] = theme[key];
    }
    if (!power.chat_width) power.chat_width = defaults.chat_width;
    return { ...settings, power_user: power };
}

export function themeSnapshot(settings: Settings, name: string, previous?: Theme): Theme {
    const power = settings.power_user;
    const theme: Theme = { ...previous, name };
    for (const [key, value] of Object.entries(defaults)) theme[key] = power?.[key] ?? value;
    if (power?.click_to_edit === undefined && power?.chat_display === 2) theme.click_to_edit = true;
    for (const [key, [, , fallback]] of Object.entries(colors)) theme[key] = power?.[key] ?? fallback;
    return theme;
}

export function scale(value: unknown, min: number, max: number, fallback: number) {
    return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

export const positions = [
    'top-left',
    'top-center',
    'top-right',
    'bottom-left',
    'bottom-center',
    'bottom-right',
] as const;

export function toastPosition(value: unknown) {
    return positions.find((position) => 'toast-' + position === value) ?? 'top-center';
}

export function displaySettings(power: Settings['power_user']) {
    const root = document.documentElement;
    const body = document.body.classList;
    const tint = document.querySelector('meta[name=theme-color]');
    for (const [key, [, token, fallback]] of Object.entries(colors)) {
        const color = power?.[key];
        const value = typeof color === 'string' && CSS.supports('color', color) ? color : fallback;
        root.style.setProperty('--SmartTheme' + token + 'Color', value);
        if (key === 'blur_tint_color') tint?.setAttribute('content', value);
    }
    root.style.setProperty('--fontScale', String(scale(power?.font_scale, 0.5, 1.5, 1)));
    root.style.setProperty('--sheldWidth', scale(power?.chat_width, 25, 100, 50) + 'vw');
    root.style.setProperty('--blurStrength', String(scale(power?.blur_strength, 0, 30, 10)));
    root.style.setProperty('--shadowWidth', String(scale(power?.shadow_width, 0, 5, 2)));
    body.toggle('bubblechat', power?.chat_display === 1);
    body.toggle('documentstyle', power?.chat_display === 2);
    body.toggle('waifuMode', !!power?.waifuMode);
    body.toggle('no-blur', power?.fast_ui_mode !== false);
    body.toggle('noShadows', !!power?.noShadows);
    body.toggle('reduced-motion', prefersReducedMotion.current || !!power?.reduced_motion);
}
