import fs from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';

import { responses } from '../../../shared/contracts/responses.ts';
import { REPO_ROOT } from '../../util/test-server.ts';
import type { Visitor } from './pair.ts';

export const GOLDEN = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

/** Keep the startup snapshot out of the second in which the first save might overwrite it on the reference. */
export function keepStartupSnapshot({ userDirectory }: { userDirectory: string }) {
    const backups = path.join(userDirectory, 'backups');
    const names = fs.readdirSync(backups).filter((name) => name.startsWith('settings_default-user_'));
    expect(names).toEqual([expect.stringMatching(/^settings_default-user_\d{8}-\d{6}\.json$/)]);
    const file = path.join(backups, names[0]);
    expect(fs.readFileSync(file).equals(fs.readFileSync(path.join(userDirectory, 'settings.json')))).toBe(true);
    fs.renameSync(file, path.join(backups, 'settings_default-user_startup.json'));
}

/** All upload routes use the avatar field for files. */
export function formWithFile(name: string, content: Buffer<ArrayBuffer> | string, fields: Record<string, string> = {}) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
        form.set(key, value);
    }
    form.set('avatar', new Blob([content]), name);
    return form;
}

/** Each server gives the new folder its own ID, masked in the ordinary comparison. */
export async function createBackgroundFolder(visitor: Visitor, name: string, file?: string) {
    const made = await visitor.send({ path: '/api/image-metadata/folders/create', json: { name } });
    expect(visitor.compare(made, 200).json).toMatchObject({ name: name.trim() });
    const folder = responses['POST /api/image-metadata/folders/create'].shape.body;
    const id = (body: Buffer | undefined) => folder.parse(JSON.parse(String(body))).id;
    const ids = { reference: id(made.reference.exchange.body), candidate: id(made.candidate.exchange.body) };
    if (file) {
        await visitor.same(
            (side) => ({
                path: '/api/image-metadata/folders/assign',
                json: { paths: [`backgrounds/${file}`], id: ids[side.name] },
            }),
            200,
        );
    }
    return ids;
}
