import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Writable } from 'node:stream';

import multer from 'multer';
import { type Middleware, type NodeHandler, nodeMiddleware } from '../routing.ts';
import { MiB, requestLimits } from './request-limits.ts';

class FormTooLarge extends Error {}

// Multer supports streamHandler, but @types/multer does not yet include it.
type UploadOptions = multer.Options & {
    streamHandler: (req: IncomingMessage, parser: Writable) => void;
};

/**
 * Multer limits each part. Also bound the whole form, including repeated fields
 * and boundaries, even if the client sends it in chunks without Content-Length.
 */
function limitForm(total: number): UploadOptions['streamHandler'] {
    return function streamHandler(req, parser) {
        let bytes = 0;
        req.on('data', (chunk: Buffer) => {
            bytes += chunk.length;
            if (bytes > total && !parser.destroyed) {
                req.unpipe(parser);
                parser.destroy(new FormTooLarge());
            }
        });
        req.pipe(parser);
    };
}

/**
 * The pages, public users routes and ping used to ignore multipart bodies.
 * Keep ignoring their fields, but refuse files there too.
 */
export function upload(dest?: string): Middleware {
    const storage = dest ? multer.diskStorage({ destination: dest }) : undefined;
    return async function multerMiddleware(c, next) {
        const { incoming } = c.env;
        if (incoming.readableEnded || !/^multipart\//i.test(incoming.headers['content-type'] ?? '')) return next();

        const { body, file } = requestLimits(c);
        const total = body + file;
        const options: UploadOptions = {
            storage,
            defParamCharset: 'utf8',
            limits: {
                fieldSize: body * MiB,
                fileSize: file * MiB,
                fieldNestingDepth: 10,
                fieldArrayIndexLimit: 1000,
            },
            streamHandler: limitForm(total * MiB),
        };
        const form = multer(options);
        // Multer types its parser as an Express handler, but it only uses the Node streams.
        const parser = nodeMiddleware((dest && file ? form.single('avatar') : form.none()) as NodeHandler);
        try {
            return await parser(c, async () => {
                if (!dest) incoming.body = {};
                // A filename check or another middleware can reject a parsed upload before the handler runs.
                const upload = incoming.file;
                try {
                    await next();
                } finally {
                    if (upload) fs.rmSync(upload.path, { force: true });
                }
            });
        } catch (error) {
            if (error instanceof FormTooLarge) return c.text(`Multipart form exceeds the ${total} MiB limit.`, 413);
            if (error instanceof multer.MulterError) {
                if (error.code === 'LIMIT_FIELD_VALUE') return c.text(`Form field exceeds the ${body} MiB limit.`, 413);
                if (error.code === 'LIMIT_FILE_SIZE')
                    return c.text(`Uploaded file exceeds the ${file} MiB limit.`, 413);
                if (error.code === 'LIMIT_UNEXPECTED_FILE' && !file)
                    return c.text('This route does not accept files.', 400);
            }
            throw error;
        }
    };
}
