import fs from 'node:fs';
import path from 'node:path';

import type { UserDirectoryList } from './users.ts';
import { SETTINGS_FILE } from './constants.ts';
import { copyBackup, listBackupFiles, removeOldBackups } from './util.ts';

export function getSettingsBackupFilePrefix(handle: string) {
    return `settings_${handle}_`;
}

const snapshotSuffix = /^(\d{8}-\d{6})(?:-(\d+))?\.json$/;

// Manually named snapshots still appear in the restore dialog. Only dated copies are pruned.
const byNumber = new Intl.Collator('en', { numeric: true });

export function listSnapshots(directory: string, handle: string) {
    const prefix = getSettingsBackupFilePrefix(handle);
    return fs
        .readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.startsWith(prefix))
        .map(({ name }) => {
            const stat = fs.statSync(path.join(directory, name));
            return { date: stat.ctimeMs, name, size: stat.size };
        })
        .sort((a, b) => b.date - a.date || byNumber.compare(path.parse(b.name).name, path.parse(a.name).name));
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

    const prefix = getSettingsBackupFilePrefix(handle);
    const files = listBackupFiles(backups, prefix, snapshotSuffix);
    if (preventDuplicates && files.length) {
        const latest = path.join(backups, files[0].name);
        if (
            fs.statSync(latest).size === fs.statSync(source).size &&
            fs.readFileSync(latest).equals(fs.readFileSync(source))
        ) {
            return;
        }
    }

    copyBackup(source, backups, prefix, files);
    removeOldBackups(backups, prefix, snapshotSuffix);
}
