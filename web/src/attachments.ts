import * as z from 'zod/mini';

const mediaItem = z.looseObject({
    url: z.string().check(z.minLength(1)),
    type: z._default(z.string(), 'image'),
    title: z.nullish(z.string()),
    append_title: z.nullish(z.boolean()),
});
const fileItem = z.looseObject({
    url: z._default(z.string(), ''),
    name: z._default(z.string(), 'Attachment'),
    text: z.nullish(z.string()),
});

// Project the older aliases onto the current format without migrating the JSONL on read.
export function messageAttachments(extra: unknown, fallbackDisplay?: unknown) {
    const raw = (extra ?? {}) as Record<string, unknown>;
    // Keep the original slots for writes. Other clients can store entries this preview cannot display.
    const rawMedia: unknown[] = Array.isArray(raw.media) ? [...raw.media] : [];
    const rawFiles: unknown[] = Array.isArray(raw.files) ? [...raw.files] : [];
    if (raw.file) rawFiles.push(raw.file);
    const files: z.output<typeof fileItem>[] = [];
    const fileSlots: number[] = [];
    for (const [slot, item] of rawFiles.entries()) {
        const file = fileItem.safeParse(item).data;
        if (file && (file.url || file.text)) {
            files.push(file);
            fileSlots.push(slot);
        }
    }
    let display: 'list' | 'gallery' = (raw.media_display || fallbackDisplay) === 'gallery' ? 'gallery' : 'list';
    if (Array.isArray(raw.image_swipes)) {
        for (const url of raw.image_swipes) {
            if (typeof url !== 'string' || !url) continue;
            display = 'gallery';
            rawMedia.push({ type: 'image', url });
        }
    }
    const media: z.output<typeof mediaItem>[] = [];
    const mediaSlots: number[] = [];
    for (const [slot, item] of rawMedia.entries()) {
        const parsed = mediaItem.safeParse(item).data;
        if (parsed) {
            media.push(parsed);
            mediaSlots.push(slot);
        }
    }
    let index = mediaSlots.indexOf(Number(raw.media_index));
    if (typeof raw.image === 'string' && raw.image) {
        let selected = media.findIndex((item) => item.type === 'image' && item.url === raw.image);
        if (selected < 0) {
            const image = { type: 'image', url: raw.image };
            selected = media.length;
            mediaSlots.push(rawMedia.length);
            media.push(image);
            rawMedia.push(image);
        }
        if (display === 'gallery') index = selected;
    }
    return { media, files, display, index: Math.max(0, index), rawMedia, rawFiles, mediaSlots, fileSlots };
}

export function attachmentUrl(value: string) {
    if (value.startsWith('data:image/')) return value;
    if (!value || !URL.canParse(value, location.origin)) return;
    const url = new URL(value, location.origin);
    if (url.origin === location.origin) return url.href;
}

export function dataUrl(blob: Blob) {
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}
