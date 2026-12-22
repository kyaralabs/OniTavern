import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { backupUserSettings, listSnapshots } from '../../src/settings-snapshots.ts';

const stem = 'settings_mira_20260430-121314';
let root;
let backups;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-snapshots-'));
    backups = path.join(root, 'backups');
    fs.mkdirSync(backups);
    vi.stubEnv('SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS', '50');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 3, 30, 12, 13, 14));
});

afterEach(() => {
    vi.unstubAllEnvs();
    vi.useRealTimers();
    fs.rmSync(root, { recursive: true, force: true });
});

/** @param {number} value */
function save(value, automatic = false) {
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ value }));
    backupUserSettings({ root, backups }, 'mira', automatic);
}

const names = () => listSnapshots(backups, 'mira').map(({ name }) => name);

test('snapshots in the same second keep their contents and are listed newest first', () => {
    save(0, true);
    for (let n = 1; n <= 10; n++) save(n);
    save(10, true); // The latest copy is identical.
    const expected = Array.from({ length: 11 }, (_, n) => (n ? `${stem}-${n}.json` : `${stem}.json`));
    expect(names()).toEqual(expected.reverse());
    for (const [index, name] of names().entries()) {
        expect(fs.readFileSync(path.join(backups, name), 'utf8')).toBe(JSON.stringify({ value: 10 - index }));
    }

    save(0, true); // Matching an older copy must not suppress a new one.
    expect(names()[0]).toBe(`${stem}-11.json`);
    vi.advanceTimersByTime(1000);
    save(0);
    expect(names()[0]).toBe('settings_mira_20260430-121315.json');
});

test('with room for one snapshot, each copy replaces the oldest even after the original is gone', () => {
    vi.stubEnv('SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS', '1');
    save(0);
    save(1);
    expect(names()).toEqual([`${stem}-1.json`]);
    save(2);
    expect(names()).toEqual([`${stem}-2.json`]);
});

test('only timestamped snapshots count towards the limit, and a negative limit keeps them all', () => {
    const notes = path.join(backups, 'settings_mira_notes.json');
    fs.writeFileSync(notes, '{}');
    vi.stubEnv('SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS', '-1');
    save(0);
    save(1);
    // A copy or restore can give the oldest snapshot the newest filesystem timestamp.
    const later = new Date(2030, 0, 1);
    fs.utimesSync(path.join(backups, `${stem}.json`), later, later);
    expect(fs.readdirSync(backups)).toHaveLength(3);
    vi.stubEnv('SILLYTAVERN_BACKUPS_COMMON_NUMBEROFBACKUPS', '1');
    save(2);
    expect(fs.readdirSync(backups).sort()).toEqual([`${stem}-2.json`, path.basename(notes)]);
});
