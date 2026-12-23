import fs, { promises as fsPromises } from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync, default as writeFileAtomic } from 'write-file-atomic';

import type { UserDirectoryList } from '../users.ts';
import { color, tryParse } from '../util.ts';
import { validateFileName } from '../middleware/validateFileName.ts';
import { createRouter, getUser, send, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';

export const router = createRouter();

const metadataKeys = ['chat_metadata', 'past_metadata'] as const;

// Older group files can still hold metadata for the active chat and past chats.
export type GroupFile = Partial<ReturnType<typeof getBody<'POST /api/groups/edit'>>> & {
    chat_metadata?: object;
    past_metadata?: Record<string, object>;
    date_added?: number;
    create_date?: string;
    date_last_chat?: number;
    chat_size?: number;
};

// Before groups could have several chats, their only history used the group's ID.
export function groupChatIds(group: GroupFile) {
    if (group.chats != null) return Array.isArray(group.chats) ? group.chats : [];
    const id = group.chat_id ?? group.id;
    return typeof id === 'string' || typeof id === 'number' ? [id] : [];
}

/** Warns if group data contains deprecated metadata keys and removes them. */
function warnOnGroupMetadata(groupData: Record<string, unknown>) {
    for (const key of metadataKeys) {
        if (Object.hasOwn(groupData, key)) {
            console.warn(color.yellow(`Group JSON data for "${groupData.id}" contains deprecated key "${key}".`));
            delete groupData[key];
        }
    }
}

/** Migrates group metadata to include chat metadata for each group chat instead of the group itself. */
export async function migrateGroupChatsMetadataFormat(userDirectories: UserDirectoryList[]) {
    for (const userDirs of userDirectories) {
        try {
            let anyDataMigrated = false;
            const backupPath = path.join(userDirs.backups, '_group_metadata_update');
            const groupFiles = await fsPromises.readdir(userDirs.groups, { withFileTypes: true });
            const groupChatFiles = await fsPromises.readdir(userDirs.groupChats, { withFileTypes: true });
            for (const groupFile of groupFiles) {
                try {
                    const isJsonFile = groupFile.isFile() && path.extname(groupFile.name) === '.json';
                    if (!isJsonFile) {
                        continue;
                    }
                    const groupFilePath = path.join(userDirs.groups, groupFile.name);
                    const groupDataRaw = await fsPromises.readFile(groupFilePath, 'utf8');
                    const groupData = tryParse<GroupFile>(groupDataRaw);
                    const needsMigration = groupData && metadataKeys.some((key) => Object.hasOwn(groupData, key));
                    if (!needsMigration) {
                        continue;
                    }
                    if (!fs.existsSync(backupPath)) {
                        await fsPromises.mkdir(backupPath, { recursive: true });
                    }
                    await fsPromises.copyFile(groupFilePath, path.join(backupPath, groupFile.name));
                    const allMetadata = {
                        ...(groupData.past_metadata || {}),
                        [String(groupData.chat_id)]: groupData.chat_metadata || {},
                    };
                    if (!Array.isArray(groupData.chats)) {
                        console.warn(color.yellow(`Group ${groupFile.name} has no chats array, skipping migration.`));
                        continue;
                    }
                    for (const chatId of groupData.chats) {
                        try {
                            const chatFileName = sanitize(`${chatId}.jsonl`);
                            const chatFileDirent = groupChatFiles.find((f) => f.isFile() && f.name === chatFileName);
                            if (!chatFileDirent) {
                                console.warn(color.yellow(`Group chat file ${chatId} not found, skipping migration.`));
                                continue;
                            }
                            const chatFilePath = path.join(userDirs.groupChats, chatFileName);
                            const chatMetadata = allMetadata[chatId] || {};
                            const chatDataRaw = await fsPromises.readFile(chatFilePath, 'utf8');
                            const chatData = chatDataRaw
                                .split('\n')
                                .filter((line) => line.trim())
                                .map(tryParse<object>)
                                .filter((entry) => !!entry);
                            const alreadyHasMetadata =
                                chatData.length > 0 && Object.hasOwn(chatData[0], 'chat_metadata');
                            if (alreadyHasMetadata) {
                                console.log(
                                    color.yellow(`Group chat ${chatId} already has chat metadata, skipping update.`),
                                );
                                continue;
                            }
                            await fsPromises.copyFile(chatFilePath, path.join(backupPath, chatFileName));
                            const chatHeader = {
                                chat_metadata: chatMetadata,
                                user_name: 'unused',
                                character_name: 'unused',
                            };
                            const newChatData = [chatHeader, ...chatData];
                            const newChatDataRaw = newChatData.map((entry) => JSON.stringify(entry)).join('\n');
                            await writeFileAtomic(chatFilePath, newChatDataRaw, 'utf8');
                            console.log(`Updated group chat data format for ${chatId}`);
                            anyDataMigrated = true;
                        } catch (chatError) {
                            console.error(color.red(`Could not update existing chat data for ${chatId}`), chatError);
                        }
                    }
                    delete groupData.chat_metadata;
                    delete groupData.past_metadata;
                    await writeFileAtomic(groupFilePath, JSON.stringify(groupData, null, 4), 'utf8');
                    console.log(`Migrated group chats metadata for group: ${groupData.id}`);
                    anyDataMigrated = true;
                } catch (groupError) {
                    console.error(color.red(`Could not process group file ${groupFile.name}`), groupError);
                }
            }
            if (anyDataMigrated) {
                console.log(color.green(`Completed migration of group chats metadata for user at ${userDirs.root}`));
                console.log(color.cyan(`Backups of modified files are located at ${backupPath}`));
            }
        } catch (directoryError) {
            console.error(
                color.red(`Error migrating group chats metadata for user at ${userDirs.root}`),
                directoryError,
            );
        }
    }
}

router.post('/all', (c) => {
    const { directories } = getUser(c);
    const groups: GroupFile[] = [];

    if (!fs.existsSync(directories.groups)) {
        fs.mkdirSync(directories.groups);
    }

    const files = fs.readdirSync(directories.groups).filter((x) => path.extname(x) === '.json');
    const chats = fs.readdirSync(directories.groupChats).filter((x) => path.extname(x) === '.jsonl');

    files.forEach(function (file) {
        try {
            const filePath = path.join(directories.groups, file);
            const fileContents = fs.readFileSync(filePath, 'utf8');
            const group: GroupFile = JSON.parse(fileContents);
            const groupStat = fs.statSync(filePath);
            group.date_added = groupStat.birthtimeMs;
            group.create_date = new Date(groupStat.birthtimeMs).toISOString();

            let chat_size = 0;
            let date_last_chat = 0;

            const chatIds = new Set(groupChatIds(group).map(String));
            for (const chat of chats) {
                if (chatIds.has(path.parse(chat).name)) {
                    const chatStat = fs.statSync(path.join(directories.groupChats, chat));
                    chat_size += chatStat.size;
                    date_last_chat = Math.max(date_last_chat, chatStat.mtimeMs);
                }
            }

            group.date_last_chat = date_last_chat;
            group.chat_size = chat_size;
            groups.push(group);
        } catch (error) {
            console.error(error);
        }
    });

    return send(c, groups);
});

router.post('/create', (c) => {
    const body = getBody<'POST /api/groups/create'>(c);
    const { directories } = getUser(c);

    warnOnGroupMetadata(body);
    const id = String(Date.now());
    const groupMetadata = {
        id,
        name: body.name ?? 'New Group',
        members: body.members ?? [],
        avatar_url: body.avatar_url,
        allow_self_responses: !!body.allow_self_responses,
        hideMutedSprites: body.hideMutedSprites,
        activation_strategy: body.activation_strategy ?? 0,
        generation_mode: body.generation_mode ?? 0,
        disabled_members: body.disabled_members ?? [],
        fav: body.fav,
        chat_id: body.chat_id ?? id,
        chats: body.chats ?? [id],
        auto_mode_delay: body.auto_mode_delay ?? 5,
        generation_mode_join_prefix: body.generation_mode_join_prefix ?? '',
        generation_mode_join_suffix: body.generation_mode_join_suffix ?? '',
    };
    const pathToFile = path.join(directories.groups, sanitize(`${id}.json`));
    const fileData = JSON.stringify(groupMetadata, null, 4);

    if (!fs.existsSync(directories.groups)) {
        fs.mkdirSync(directories.groups);
    }

    writeFileAtomicSync(pathToFile, fileData);
    return send(c, groupMetadata);
});

router.post('/edit', validateFileName('id'), (c) => {
    const body = getBody<'POST /api/groups/edit'>(c);
    const { directories } = getUser(c);
    if (!body.id) {
        return sendStatus(c, 400);
    }
    warnOnGroupMetadata(body);
    const id = body.id;
    const pathToFile = path.join(directories.groups, sanitize(`${id}.json`));
    const fileData = JSON.stringify(body, null, 4);

    writeFileAtomicSync(pathToFile, fileData);
    return send(c, { ok: true });
});

router.post('/delete', validateFileName('id'), async (c) => {
    const body = getBody<'POST /api/groups/delete'>(c);
    const { directories } = getUser(c);
    if (!body.id) {
        return sendStatus(c, 400);
    }

    const id = body.id;
    const pathToGroup = path.join(directories.groups, sanitize(`${id}.json`));

    try {
        // Delete group chats
        const group: GroupFile = JSON.parse(fs.readFileSync(pathToGroup, 'utf8'));

        if (group) {
            for (const chat of groupChatIds(group)) {
                console.info('Deleting group chat', chat);
                const pathToFile = path.join(directories.groupChats, sanitize(`${chat}.jsonl`));

                if (fs.existsSync(pathToFile)) {
                    fs.unlinkSync(pathToFile);
                }
            }
        }
    } catch (error) {
        console.error('Could not delete group chats. Clean them up manually.', error);
    }

    if (fs.existsSync(pathToGroup)) {
        fs.unlinkSync(pathToGroup);
    }

    return send(c, { ok: true });
});
