import path from 'node:path';

import { REPO_ROOT } from '../../util/test-server.js';

export const GOLDEN = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

/**
 * @param {string} name Name of the file
 * @param {Buffer<ArrayBuffer> | string} content What the file holds
 * @param {Record<string, string>} [fields] The other fields of the form
 * @returns {FormData} A form with a file in the field that the server reads a file from
 */
export function formWithFile(name, content, fields = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
        form.set(key, value);
    }
    form.set('avatar', new Blob([content]), name);
    return form;
}
