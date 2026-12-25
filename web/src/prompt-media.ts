import { toast } from 'svelte-sonner';
import type { ChatMessage } from '#shared/chat-completion-history.ts';
import { messageAttachments } from './attachments.ts';
import type { ChatRows } from './chat.ts';
import { fields } from './solo.ts';
import type { Uploads } from './upload.ts';
import type { GenerationType } from './solo-prompt.ts';

// Read files before binding the shared macro registry. The engine adds their text
// after prompt regexes and before scanning World Info, even outside the image budget.
export async function prepareMedia(
    chat: ChatRows,
    uploads: Uploads,
    type: GenerationType,
    display: unknown,
    signal: AbortSignal,
) {
    const rows: ChatRows = [...chat, { extra: uploads.extra }];
    const prepared = await Promise.all(
        rows.map(async (row, i) => {
            if (!row.extra || row.is_system || (type === 'swipe' && i === chat.length - 1)) return;
            const data = messageAttachments(row.extra, display);
            if (!data.media.length && !data.files.length) return;
            const texts = [];
            for (const file of data.files) {
                try {
                    let text = file.text;
                    if (!text) {
                        const response = await uploads.read(file.url);
                        text = await response.text();
                        file.text = text;
                    }
                    if (text) texts.push(text);
                } catch {
                    signal.throwIfAborted();
                    toast.warning('Could not read ' + file.name + '. Skipping this file.', { position: 'top-center' });
                }
            }
            return { ...data, prefix: texts.length ? texts.join('\n\n') + '\n\n' : '' };
        }),
    );
    // History filtering and prompt injections can change row numbers. The engine
    // keeps the extra object from each normalized row.
    const lookup = new Map<unknown, (typeof prepared)[number]>();
    return {
        normalize(row: ChatRows[number], i: number) {
            const data = prepared[i];
            // Some media-only rows have no text. Keep the saved row intact.
            if (typeof row.mes !== 'string') row = { ...row, mes: '' };
            // The engine expands the first greeting in place.
            if (!data) return i === 0 ? { ...row } : row;
            const extra = {
                ...fields(row.extra),
                media: data.media,
                ...(data.files.length ? { files: data.files, fileLength: data.prefix.length } : {}),
            };
            lookup.set(extra, data);
            return { ...row, extra };
        },
        getMediaDisplay: (row: ChatMessage) => lookup.get(row.extra)?.display ?? 'list',
        getMediaIndex: (row: ChatMessage) => lookup.get(row.extra)?.index ?? 0,
        appendFileContent: async (row: ChatMessage, text: string) => (lookup.get(row.extra)?.prefix ?? '') + text,
    };
}

export async function loadImage(url: string) {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
}

export async function createThumbnail(url: string, maxWidth: number | null, maxHeight: number | null) {
    const image = await loadImage(url);
    const { width, height } = image;
    const scale = Math.min(1, (maxWidth ?? width) / width, (maxHeight ?? height) / height);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Could not convert the image.');
    context.imageSmoothingQuality = 'high';
    context.fillStyle = 'white';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg');
}
