import type { Settings } from '../../shared/contracts/settings.ts';
import { api } from './api.ts';
import { attachmentUrl } from './attachments.ts';
import { fields, string, type Fields } from './fields.ts';

export function backgroundPath(file: string) {
    return 'backgrounds/' + encodeURIComponent(file);
}

export function backgroundUrl(file: string, custom = false) {
    return 'url("' + (custom ? file : backgroundPath(file)) + '")';
}

export function thumbnail(file: string) {
    return '/thumbnail?type=bg&file=' + encodeURIComponent(file);
}

export function backgroundSettings(settings?: Settings) {
    const saved = fields(settings?.background);
    const name = string(saved.name) || '__transparent.png';
    const columns = Number(saved.thumbnailColumns);
    return {
        ...saved,
        name,
        url: string(saved.url) || backgroundUrl(name),
        fitting: string(saved.fitting) || 'classic',
        animation: !!saved.animation,
        sortOrder: string(saved.sortOrder) || 'az',
        thumbnailColumns:
            Number.isInteger(columns) && columns >= 2 && columns <= 8
                ? columns
                : matchMedia('(max-width: 480px)').matches
                  ? 3
                  : 5,
    };
}

export function withBackground(settings: Settings, file: string): Settings {
    return { ...settings, background: { ...fields(settings.background), name: file, url: backgroundUrl(file) } };
}

export function chatBackgrounds(metadata?: Fields): string[] {
    const paths = metadata?.chat_backgrounds;
    return Array.isArray(paths) ? paths.filter((value): value is string => typeof value === 'string' && !!value) : [];
}

// Older chat imports escaped the entire path in the lock, but kept the raw
// path in the list. Use the same escaping as image uploads on the original page.
export function restoreBackground(metadata: Fields) {
    const lock = string(metadata.custom_background);
    if (!lock) return;
    const files = chatBackgrounds(metadata);
    if (files.some((file) => file === lock || backgroundUrl(file, true) === lock)) return;
    const index = files.findIndex((file) => backgroundUrl(encodeURI(file), true) === lock);
    if (index >= 0) {
        files[index] = files[index].replace(/[%#?\\]/g, encodeURIComponent);
        metadata.chat_backgrounds = files;
        metadata.custom_background = backgroundUrl(files[index], true);
    }
}

// CSS in user files is relative to the original page at /, even at /next/.
export function backgroundImage(value: string) {
    const path = /^url\((["']?)(.*?)\1\)$/.exec(value)?.[2] ?? value;
    return attachmentUrl(path);
}

export function backgroundTitle(file: string) {
    return (file.split('/').pop() || file).replace(/\.[^.]+$/, '');
}

export function sortBackgrounds(
    files: string[],
    order: string,
    timestamps?: Record<string, { addedTimestamp?: number }>,
) {
    if (order === 'newest' || order === 'oldest') {
        // Chat uploads are appended in order. Only global images have a metadata index.
        if (!timestamps) return order === 'newest' ? [...files].reverse() : files;
        const time = (file: string) => timestamps['backgrounds/' + file]?.addedTimestamp ?? 0;
        return [...files].sort((a, b) => (order === 'newest' ? time(b) - time(a) : time(a) - time(b)));
    }
    const compare = new Intl.Collator(undefined, { sensitivity: 'base' }).compare;
    return [...files].sort((a, b) => (order === 'za' ? compare(b, a) : compare(a, b)));
}

export async function globalBackgrounds(settings: Settings) {
    const { images } = await api('POST /api/backgrounds/all', {});
    const { sortOrder } = backgroundSettings(settings);
    const dates =
        sortOrder === 'newest' || sortOrder === 'oldest'
            ? await api('POST /api/image-metadata/all', { body: { prefix: 'backgrounds/' } })
            : undefined;
    return sortBackgrounds(
        images.map((image) => image.filename),
        sortOrder,
        dates?.images,
    );
}
