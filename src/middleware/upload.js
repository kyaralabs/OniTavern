import multer from 'multer';
import { nodeMiddleware } from '../routing.js';

/**
 * Stream files to disk. A field can contain a whole chat, but the form field
 * names must not create deeply nested objects or sparse arrays.
 * @param {string} dest
 */
export function upload(dest) {
    return nodeMiddleware(
        multer({
            dest,
            defParamCharset: 'utf8',
            limits: {
                fieldSize: 500 * 1024 * 1024,
                fieldNestingDepth: 10,
                fieldArrayIndexLimit: 1000,
            },
        }).single('avatar'),
    );
}
