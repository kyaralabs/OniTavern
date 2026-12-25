import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { removeWebpackCache } from '../../src/config-init.ts';

describe('removeWebpackCache', () => {
    let root: string;

    beforeAll(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'onitavern-webpack-cache-'));
    });

    afterAll(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    test('removes the cache folder', () => {
        const dataRoot = path.join(root, 'folder');
        fs.mkdirSync(path.join(dataRoot, '_webpack', 'ddf185cede8bf412', 'output'), { recursive: true });
        fs.writeFileSync(path.join(dataRoot, '_webpack', 'ddf185cede8bf412', 'output', 'lib.js'), '');
        fs.mkdirSync(path.join(dataRoot, 'default-user'));

        removeWebpackCache(dataRoot);

        expect(fs.readdirSync(dataRoot)).toEqual(['default-user']);
    });

    test('removes a link to the cache, not what it links to', () => {
        const dataRoot = path.join(root, 'link');
        const target = path.join(root, 'shared-cache');
        fs.mkdirSync(dataRoot);
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, 'kept'), '');
        fs.symlinkSync(target, path.join(dataRoot, '_webpack'), 'junction');

        removeWebpackCache(dataRoot);

        expect(fs.readdirSync(dataRoot)).toEqual([]);
        expect(fs.readdirSync(target)).toEqual(['kept']);
    });

    test('does nothing when there is no cache', () => {
        const dataRoot = path.join(root, 'none');
        fs.mkdirSync(dataRoot);

        expect(() => removeWebpackCache(dataRoot)).not.toThrow();
        expect(fs.readdirSync(dataRoot)).toEqual([]);
    });
});
