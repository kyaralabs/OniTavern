import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';

import { REPO_ROOT } from '../../util/test-server.js';

export const GOLDEN = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

/**
 * Keep the startup snapshot out of the second in which the first save might overwrite it on the reference.
 * @param {{ userDirectory: string }} side
 */
export function keepStartupSnapshot({ userDirectory }) {
    const backups = path.join(userDirectory, 'backups');
    const names = fs.readdirSync(backups).filter((name) => name.startsWith('settings_default-user_'));
    expect(names).toEqual([expect.stringMatching(/^settings_default-user_\d{8}-\d{6}\.json$/)]);
    const file = path.join(backups, names[0]);
    expect(fs.readFileSync(file).equals(fs.readFileSync(path.join(userDirectory, 'settings.json')))).toBe(true);
    fs.renameSync(file, path.join(backups, 'settings_default-user_startup.json'));
}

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
