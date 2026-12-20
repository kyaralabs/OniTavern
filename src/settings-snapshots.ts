import fs from 'node:fs';
import path from 'node:path';

import type { UserDirectoryList } from './users.ts';
import { SETTINGS_FILE } from './constants.ts';
import { generateTimestamp, removeOldBackups } from './util.ts';

export function getSettingsBackupFilePrefix(handle: string) {
    return `settings_${handle}_`;
}

// The filesystem can give several copies the same time. Compare the stems so the original comes before
// the numbered copies, and compare the numbers as numbers so 10 comes after 9.
const byNumber = new Intl.Collator('en', { numeric: true });

function compareNames(a: string, b: string) {
    return byNumber.compare(path.parse(a).name, path.parse(b).name);
}

/**
 * Lists the user's settings snapshots, newest first.
 * @param files Entries already read when making a backup.
 */
export function listSnapshots(
    directory: string,
    handle: string,
    files: string[] = fs.readdirSync(directory),
): { name: string; date: number; size: number }[] {
    const prefix = getSettingsBackupFilePrefix(handle);
    return files
        .filter((name) => name.startsWith(prefix))
        .map((name) => {
            const stat = fs.statSync(path.join(directory, name));
            return { date: stat.ctimeMs, name, size: stat.size };
        })
        .sort((a, b) => b.date - a.date || compareNames(b.name, a.name));
}

/** @param preventDuplicates Skip an automatic backup if the latest snapshot already holds these settings */
export function backupUserSettings(
    { root, backups }: Pick<UserDirectoryList, 'root' | 'backups'>,
    handle: string,
    preventDuplicates: boolean,
) {
    const source = path.join(root, SETTINGS_FILE);
    if (!fs.existsSync(source)) {
        return;
    }

    const files = fs.readdirSync(backups);
    if (preventDuplicates) {
        const latest = listSnapshots(backups, handle, files)[0];
        if (latest && fs.readFileSync(path.join(backups, latest.name)).equals(fs.readFileSync(source))) {
            return;
        }
    }

    const prefix = getSettingsBackupFilePrefix(handle);
    const stem = prefix + generateTimestamp();
    // An earlier copy, even the unnumbered one, may already have been pruned.
    let next = 0;
    for (const name of files) {
        if (!name.startsWith(stem)) continue;
        const match = name.slice(stem.length).match(/^(?:-(\d+))?\.json$/);
        if (match) next = Math.max(next, Number(match[1] ?? 0) + 1);
    }

    for (;;) {
        const name = next ? `${stem}-${next}.json` : `${stem}.json`;
        try {
            fs.copyFileSync(source, path.join(backups, name), fs.constants.COPYFILE_EXCL);
            break;
        } catch (error) {
            const exists = typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST';
            if (!exists || !Number.isSafeInteger(next)) throw error;
            next++;
        }
    }
    removeOldBackups(backups, prefix, null, compareNames);
}
