import DOMPurify from 'dompurify';
import { api, fetchAttachment } from './api.ts';
import { dataUrl } from './attachments.ts';
import { newIntegrity } from './chat.ts';

const imageFormats = ['bmp', 'png', 'jpg', 'webp', 'jpeg', 'jfif', 'gif'];

function attachmentType(file: File) {
    const extension = file.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? '';
    if (/^(video|audio)\//.test(file.type)) throw new Error(`Unsupported media format for ${file.name}.`);
    if (imageFormats.includes(extension)) return { image: extension };
    if (file.type.startsWith('image/')) {
        const format = file.type.slice(6);
        if (imageFormats.includes(format)) return { image: format };
        throw new Error(`Unsupported image format for ${file.name}.`);
    }
    if (/^(docx|xlsx|pptx|odt|ods|odp)$/.test(extension)) {
        throw new Error(`Save ${file.name} as PDF or plain text first.`);
    }
    if (file.type === 'application/pdf' || extension === 'pdf') return { convert: pdfText };
    if (file.type === 'application/epub+zip' || extension === 'epub') return { convert: epubText };
    if (file.type === 'text/html' || /^html?$/.test(extension)) return { convert: htmlText };
    if (file.type === 'text/markdown' || /^(md|markdown)$/.test(extension)) return { convert: markdownText };
    return {};
}

export async function validateAttachment(file: File) {
    if (!file.size) throw new Error(`${file.name} is empty.`);
    const { image, convert } = attachmentType(file);
    if (image) {
        try {
            (await createImageBitmap(file)).close();
        } catch {
            throw new Error(`Could not read ${file.name} as an image.`);
        }
        return;
    }
    if (file.size > 350 * 1024 * 1024) throw new Error(`${file.name} exceeds the 350 MB document limit.`);
    if (convert) return;
    const sample = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
    if (sample.some((byte) => byte < 9 || (byte > 13 && byte < 32))) {
        throw new Error(`${file.name} is a binary file. Select a text document or image.`);
    }
}

// Keep the line breaks and spacing that the original converters put in prompts.
function normalize(text: string, compact = false) {
    text = text.replace(/\r/g, '').replace(/[\t\u00a0]/g, ' ');
    if (compact) {
        text = text
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .join('\n');
    } else {
        text = text.replace(/\n{4,}/g, '\n\n\n\n').replace(/^[^\S\n]+$/gm, '');
    }
    return text.replace(/ {2,}/g, ' ').trim();
}

async function markdownText(file: File) {
    return normalize(await file.text());
}

async function htmlText(file: File) {
    const { Readability, isProbablyReaderable } = await import('@mozilla/readability');
    const doc = new DOMParser().parseFromString(DOMPurify.sanitize(await file.text()), 'text/html');
    const fallback = doc.body.textContent;
    const article = isProbablyReaderable(doc) && new Readability(doc).parse()?.textContent;
    return article ? normalize(article) : normalize(fallback, true);
}

// Hono serves these vendored readers to both interfaces. Only load them for the selected format.
function reader(name: string): Promise<unknown> {
    return import(/* @vite-ignore */ `/lib/${name}`);
}

type PdfDocument = {
    numPages: number;
    getPage(index: number): Promise<{ getTextContent(): Promise<{ items: { str?: string }[] }> }>;
};

async function pdfText(file: File, signal: AbortSignal) {
    const pdfjs = (await reader('pdf.min.mjs')) as {
        GlobalWorkerOptions: { workerSrc: string };
        getDocument(data: ArrayBuffer): { promise: Promise<PdfDocument>; destroy(): Promise<void> };
    };
    pdfjs.GlobalWorkerOptions.workerSrc ||= '/lib/pdf.worker.min.mjs';
    const task = pdfjs.getDocument(await file.arrayBuffer());
    const pages = [];
    try {
        const pdf = await task.promise;
        for (let index = 1; index <= pdf.numPages; index++) {
            signal.throwIfAborted();
            const page = await pdf.getPage(index);
            const { items } = await page.getTextContent();
            pages.push(items.map((item) => item.str).join(' '));
        }
        return normalize(pages.join('\n'), true);
    } finally {
        await task.destroy();
    }
}

declare function ePub(): {
    open(file: File): Promise<void>;
    ready: Promise<unknown>;
    loadNavigation(): Promise<void>;
    spine: { each(callback: (section: { href: string }) => void): void };
    load(href: string): Promise<unknown>;
    destroy(): void;
};

async function epubText(file: File, signal: AbortSignal) {
    await reader('jszip.min.js');
    await reader('epub.min.js');
    const book = ePub();
    // Text comes from the spine. A missing table of contents would leave epub.js waiting forever.
    book.loadNavigation = () => Promise.resolve();
    try {
        // Opening explicitly lets corrupt archives reject instead of waiting forever for ready.
        await book.open(file);
        await book.ready;
        const sections: string[] = [];
        book.spine.each(({ href }) => sections.push(href));
        const chapters = [];
        for (const href of sections) {
            signal.throwIfAborted();
            const chapter = await book.load(href);
            if (chapter instanceof Document) chapters.push(chapter.body?.textContent?.trim());
        }
        return normalize(chapters.filter(Boolean).join('\n'));
    } finally {
        book.destroy();
    }
}

export type Uploads = Awaited<ReturnType<typeof uploadAttachments>>;

export async function uploadAttachments(files: readonly File[], character: string, signal: AbortSignal) {
    const uploaded = new Map<string, Blob>();
    const media: { url: string; type: 'image'; title: string; source: 'upload' }[] = [];
    const documents: { url: string; name: string; size: number; created: number }[] = [];
    for (const file of files) {
        signal.throwIfAborted();
        const { image, convert } = attachmentType(file);
        try {
            const content = convert ? new Blob([await convert(file, signal)]) : file;
            signal.throwIfAborted();
            if (!content.size) throw new Error('No readable text found.');
            const data = (await dataUrl(content)).split(',')[1];
            let path: string;
            if (image) {
                const body = { image: data, format: image, ch_name: character };
                ({ path } = await api('POST /api/images/upload', { body, signal }));
                media.push({ url: path, type: 'image', title: file.name, source: 'upload' });
            } else {
                const body = { name: newIntegrity() + '.txt', data };
                ({ path } = await api('POST /api/files/upload', { body, signal }));
                documents.push({ url: path, name: file.name, size: file.size, created: Date.now() });
            }
            // Check every upload, including images the preset or gallery leaves out of the prompt.
            const response = await fetchAttachment(path, signal);
            const stored = await response.blob();
            if (stored.size !== content.size) throw new Error('Incomplete upload.');
            uploaded.set(path, stored);
        } catch (cause) {
            signal.throwIfAborted();
            throw new Error(`Could not attach ${file.name}.`, { cause });
        }
    }
    return {
        async read(url: string) {
            const blob = uploaded.get(url);
            return blob ? new Response(blob) : fetchAttachment(url, signal);
        },
        extra: {
            ...(media.length ? { media, media_index: media.length - 1, inline_image: true } : {}),
            ...(documents.length ? { files: documents } : {}),
        },
    };
}
