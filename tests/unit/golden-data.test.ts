/**
 * Starts the real server on a copy of the golden user data folder (tests/fixtures/golden-data), loads everything
 * through the HTTP API, saves it back, and checks that every file is unchanged, or changed only in the ways listed
 * in tests/fixtures/golden-data/expected/. See tests/fixtures/golden-data/README.md.
 *
 * To accept a change on purpose, run `UPDATE_GOLDEN=1 npm run test:unit -- golden-data`, review the diff of
 * the expected/ files, and explain any newly changed file in the lists below.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import extract from 'png-chunks-extract';

import { migrateMacroSettings, migrateMovingUISettings, removeLogitBias } from '#shared/removed-sources.ts';
import type { Reply } from '../../shared/contracts/responses.ts';
import { ApiClient, createDataRoot, REPO_ROOT, startServer } from '../util/test-server.ts';
import {
    diffDataStates,
    expectJsonSnapshot,
    normalizeVolatile,
    readDataState,
    type DataState,
    type FileState,
} from '../util/data-state.ts';

type Settings = Omit<Reply<'POST /api/settings/get'>, 'quickReplyPresets'> & { quickReplyPresets: { name: string }[] };
type Group = { id: string; name: string; members: string[]; chats: string[] };
type Character = {
    avatar: string;
    name: string;
    spec?: string;
    first_mes: string;
    talkativeness: string | number;
    fav: boolean;
    tags: string[];
    chat: string;
    create_date: string;
    chat_size: number;
};
type Changes = Record<string, { added?: unknown }>;

const FIXTURES = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data');
const TEMPLATE = path.join(FIXTURES, 'default-user');
const IMPORTS = path.join(FIXTURES, 'imports');
const EXPECTED = path.join(FIXTURES, 'expected');

/**
 * Files that server startup is expected to change, and why. A change to any other file fails the test.
 * What exactly changes is in expected/startup-changes.json.
 */
const STARTUP_CHANGES = {
    'groups/1650000000000.json':
        'migrateGroupChatsMetadataFormat: chat_metadata and past_metadata move out of the group file',
    'group chats/1650000000001.jsonl': 'migrateGroupChatsMetadataFormat: gets a header line with its chat metadata',
    'group chats/1650000000002.jsonl': 'migrateGroupChatsMetadataFormat: gets a header line with its chat metadata',
    'backups/_group_metadata_update/1650000000000.json': 'migrateGroupChatsMetadataFormat: backup of the group',
    'backups/_group_metadata_update/1650000000001.jsonl': 'migrateGroupChatsMetadataFormat: backup of a chat',
    'backups/_group_metadata_update/1650000000002.jsonl': 'migrateGroupChatsMetadataFormat: backup of a chat',
    'secrets.json':
        'migrateFlatSecrets: flat keys become lists of {id, value, label, active}; deleteRemovedSecrets: NovelAI key deleted, KoboldCpp key copied to Custom',
    'backups/secrets_migration_<now:ms>.json': 'migrateFlatSecrets: backup of the flat secrets file',
    'backups/settings_default-user_<now:timestamp>.json': 'settings are backed up at startup',
    'stats.json': 'statsInit: usage statistics are created for the user',
    'thumbnails/': 'thumbnails are generated on demand',
};

/**
 * Files that loading everything through the API and saving it back is expected to change, and why.
 * What exactly changes is in expected/roundtrip-changes.json.
 */
const ROUNDTRIP_CHANGES = {
    'settings.json': 'the browser drops MovingUI, token padding, old macro settings and logit bias',
    'OpenAI Settings/Golden Preset.json': 'the browser drops logit bias from presets',
    // merge-attributes merges its request body, {avatar}, into the card, so the legacy `avatar` field ('none')
    // becomes the file name. It reads the ccv3 chunk when there is one, and writes the same data to both chunks.
    'characters/Mira.png': 'avatar field set to the file name; a ccv3 chunk is added',
    'characters/Old Tom.png': 'avatar field set; a ccv3 chunk is added; the card keeps its V1 shape',
    'characters/Vela.png': 'avatar field set; a chara chunk is added, holding the V3 data and labelled chara_card_v3',
    'characters/Bram.png':
        'avatar field set; the chara chunk is rewritten from the ccv3 data, so labelled chara_card_v3',
    'characters/Cora.png':
        'avatar field set; the chara chunk is rewritten from the ccv3 data, so labelled chara_card_v3',
    'characters/Nell.png':
        'avatar field set; the chara chunk is rewritten from the ccv3 data; the picture is encoded again, turned as its eXIf chunk asks, which drops the gAMA and eXIf chunks and the generation parameters',
    'characters/Flick.png':
        'avatar field set; a ccv3 chunk is added; the card chunks move to the end; an animated PNG is not encoded again, so it keeps its frames and its comment',
    'characters/Wren.png':
        'avatar field set; the chara chunk is rewritten from the ccv3 data, so labelled chara_card_v3',
    'chats/Old Tom/Old Tom - 2023-3-1 @10h 00m 00s 000ms.jsonl': 'chat files are saved without a trailing newline',
    'groups/1650000000000.json':
        'groups are saved with the date_added, create_date, chat_size and date_last_chat fields that /api/groups/all adds',
    'groups/1735689600000.json':
        'groups are saved with the date_added, create_date, chat_size and date_last_chat fields that /api/groups/all adds',
    'worlds/Old Atlas.json': 'world info is saved with 4-space indentation',
    'OpenAI Settings/Legacy 1.9.json': 'presets are saved with 4-space indentation',
    'backups/': 'each chat save writes a backup',
};

/** Changed files that are not explained */
function getUnexplained(changes: Record<string, unknown>, explained: Record<string, string>): string[] {
    return Object.keys(changes).filter(
        (file) => !Object.keys(explained).some((key) => (key.endsWith('/') ? file.startsWith(key) : file === key)),
    );
}

// The tests are the steps of one session on one server, and run in this order even when the others are shuffled:
// the import snapshots record the names the server gives to the second and third Juniper (Juniper1, Juniper2).
describe('golden data', { shuffle: false }, () => {
    const since = Date.now();
    let dataRoot: string;
    let userDir: string;
    let server: Awaited<ReturnType<typeof startServer>>;
    let api: ApiClient;
    let fixtureState: DataState;
    let startupState: DataState;

    const normalize = (changes: Record<string, unknown>) => normalizeVolatile(changes, { since });

    beforeAll(async () => {
        dataRoot = createDataRoot({ userTemplate: TEMPLATE });
        userDir = path.join(dataRoot, 'default-user');
        fixtureState = await readDataState(TEMPLATE);
        server = await startServer({ dataRoot });
        api = await new ApiClient(server.url).init();
        startupState = await readDataState(userDir);
    }, 60_000);

    afterAll(async () => {
        await server?.stop();
        if (dataRoot && !process.env.KEEP_GOLDEN_DATA) {
            fs.rmSync(dataRoot, { recursive: true, force: true });
        }
    });

    test('server startup changes only the listed files', () => {
        const changes = normalize(diffDataStates(fixtureState, startupState)) as Changes;
        // stats.json holds timings and is rewritten all the time: only check that it exists.
        if (changes['stats.json']) changes['stats.json'] = { added: '(not compared)' };

        expect(getUnexplained(changes, STARTUP_CHANGES)).toEqual([]);
        expectJsonSnapshot(changes, path.join(EXPECTED, 'startup-changes.json'));
    });

    test('startup backups hold the files as they were before the migrations', () => {
        const sources: [RegExp, (match: RegExpMatchArray) => string][] = [
            [/^backups\/_group_metadata_update\/(\d+)\.json$/, (m) => `groups/${m[1]}.json`],
            [/^backups\/_group_metadata_update\/(\d+)\.jsonl$/, (m) => `group chats/${m[1]}.jsonl`],
            [/^backups\/secrets_migration_\d+\.json$/, () => 'secrets.json'],
            [/^backups\/settings_default-user_\d{8}-\d{6}\.json$/, () => 'settings.json'],
        ];
        const backups = Object.keys(startupState).filter((file) => file.startsWith('backups/'));
        expect(backups).toHaveLength(5);
        for (const backup of backups) {
            const [pattern, getSource] = sources.find(([pattern]) => pattern.test(backup)) ?? [];
            expect({ backup, matched: Boolean(pattern) }).toEqual({ backup, matched: true });
            const match = pattern && backup.match(pattern);
            if (!match || !getSource) throw new Error(`No source for backup ${backup}`);
            const source = getSource(match);
            // Parsed content: the formatting of a backup does not matter.
            const content = (entry: FileState) => entry.value ?? entry.lines;
            expect({ backup, content: content(startupState[backup]) }).toEqual({
                backup,
                content: content(fixtureState[source]),
            });
        }
    });

    test('everything loads through the API', async () => {
        const settings = await api.postJson<Settings>('/api/settings/get');
        const parsedSettings = JSON.parse(settings.settings);
        expect(parsedSettings.username).toBe('Ivy');
        expect(parsedSettings.main_api).toBe('textgenerationwebui');
        expect(Object.keys(parsedSettings.power_user.personas)).toEqual(['persona-ivy.png', 'persona-wren.png']);
        expect(settings.world_names).toEqual(['Harbour Rules', 'Lumen Atlas', 'Old Atlas']);
        expect(settings.openai_setting_names).toEqual(['Golden Preset', 'Legacy 1.9']);
        expect(settings.quickReplyPresets.map((x) => x.name)).toEqual(['Golden Replies']);

        const characters = await api.postJson<Character[]>('/api/characters/all');
        const summary = Object.fromEntries(
            characters
                .sort((a, b) => a.avatar.localeCompare(b.avatar))
                .map((c) => [
                    c.avatar,
                    {
                        name: c.name,
                        spec: c.spec ?? null,
                        first_mes: c.first_mes,
                        talkativeness: c.talkativeness,
                        fav: c.fav,
                        tags: c.tags,
                        chat: c.chat,
                        create_date: c.create_date,
                        chat_size: c.chat_size,
                    },
                ]),
        );
        expectJsonSnapshot(normalize(summary), path.join(EXPECTED, 'loaded-characters.json'));

        // Each character loads on its own, and its chats are listed and readable.
        const chats: Record<string, { items: number; last: string }> = {};
        for (const character of characters) {
            const full = await api.postJson<{ name: string; json_data: string }>('/api/characters/get', {
                avatar_url: character.avatar,
            });
            expect(full.name).toBe(character.name);
            expect(JSON.parse(full.json_data).name ?? JSON.parse(full.json_data).data?.name).toBe(character.name);

            const list = await api.postJson<{ file_name: string; chat_items: number; mes: string }[]>(
                '/api/characters/chats',
                {
                    avatar_url: character.avatar,
                    metadata: true,
                },
            );
            for (const item of Array.isArray(list) ? list : []) {
                const chat = await api.postJson('/api/chats/get', {
                    avatar_url: character.avatar,
                    file_name: item.file_name.replace(/\.jsonl$/, ''),
                });
                const fileState = startupState[`chats/${character.avatar.replace('.png', '')}/${item.file_name}`];
                expect(chat).toEqual(fileState.lines);
                chats[`${character.avatar}/${item.file_name}`] = { items: item.chat_items, last: item.mes };
            }
        }
        expect(chats).toEqual({
            'Mira.png/Mira - 2025-06-01@18h30m00s.jsonl': {
                items: 8,
                last: 'Will you teach me to trim the wick?',
            },
            'Mira.png/Mira - long logbook.jsonl': {
                items: 24,
                last: expect.stringContaining('Question 24'),
            },
            'Old Tom.png/Old Tom - 2023-3-1 @10h 00m 00s 000ms.jsonl': {
                items: 3,
                last: 'Forty years I ran her.',
            },
            'Vela.png/Vela - 2025-07-01@09h00m00s.jsonl': {
                items: 1,
                last: 'Hold the lantern still, Ivy. I am measuring.',
            },
        });

        const groups = await api.postJson<Group[]>('/api/groups/all');
        expect(groups.map((g) => [g.id, g.name, g.members]).sort()).toEqual([
            ['1650000000000', 'Old Crew', ['Old Tom.png', 'Bram.png']],
            ['1735689600000', 'Harbour Watch', ['Bram.png', 'Cora.png']],
        ]);
        for (const group of groups) {
            for (const chatId of group.chats) {
                const chat = await api.postJson('/api/chats/group/get', { id: chatId });
                expect(chat).toEqual(startupState[`group chats/${chatId}.jsonl`].lines);
            }
        }

        for (const name of settings.world_names) {
            const data = await api.postJson('/api/worldinfo/get', { name });
            expect(data).toEqual(startupState[`worlds/${name}.json`].value);
        }

        const avatars = await api.postJson('/api/avatars/get');
        expect(avatars).toEqual(expect.arrayContaining(['persona-ivy.png', 'persona-wren.png']));

        const secrets = await api.postJson<Record<string, unknown>>('/api/secrets/read');
        expect(Object.keys(secrets).sort()).toEqual(
            expect.arrayContaining(['api_key_custom', 'api_key_koboldcpp', 'api_key_openai']),
        );
        expect(secrets).not.toHaveProperty('api_key_novel');
    }, 60_000);

    test('saving everything back changes only the listed files', async () => {
        const settings = await api.postJson<Settings>('/api/settings/get');
        await api.postJson('/api/settings/save', JSON.parse(settings.settings));

        // The raw API round trip preserves old settings. The browser removes the retired keys on its next save.
        const roundtrip = await api.postJson<Settings>('/api/settings/get');
        expect(roundtrip.settings).toBe(settings.settings);
        const saved = JSON.parse(roundtrip.settings);
        expect(migrateMovingUISettings(saved.power_user)).toEqual({ changed: true, notice: false });
        expect(removeLogitBias(saved.oai_settings)).toEqual({ changed: true, notice: false });
        expect(migrateMacroSettings(saved)).toEqual({ changed: true });
        delete saved.power_user.token_padding;
        await api.postJson('/api/settings/save', saved);

        for (const [index, name] of settings.openai_setting_names.entries()) {
            const preset = JSON.parse(settings.openai_settings[index]);
            removeLogitBias(preset);
            await api.postJson('/api/presets/save', {
                apiId: 'openai',
                name,
                preset,
            });
        }

        for (const preset of settings.quickReplyPresets) {
            expect((await api.post('/api/quick-replies/save', preset)).status).toBe(200);
        }

        for (const name of settings.world_names) {
            const data = await api.postJson('/api/worldinfo/get', { name });
            await api.postJson('/api/worldinfo/edit', { name, data });
        }

        const mergeResults: Record<string, unknown> = {};
        for (const character of await api.postJson<Character[]>('/api/characters/all')) {
            // The server reads the card, merges nothing into it, and writes it back.
            const response = await api.post('/api/characters/merge-attributes', { avatar: character.avatar });
            mergeResults[character.avatar] = response.ok ? 'ok' : await response.json();

            const list = await api.postJson<{ file_name: string }[]>('/api/characters/chats', {
                avatar_url: character.avatar,
                simple: true,
            });
            for (const item of Array.isArray(list) ? list : []) {
                const fileName = item.file_name.replace(/\.jsonl$/, '');
                const chat = await api.postJson('/api/chats/get', {
                    avatar_url: character.avatar,
                    file_name: fileName,
                });
                await api.postJson('/api/chats/save', {
                    avatar_url: character.avatar,
                    file_name: fileName,
                    chat,
                });
            }
        }

        // A chat with saved translations in both directions, including translated reasoning.
        const translatedChat = 'chats/Mira/Mira - 2025-06-01@18h30m00s.jsonl';
        expect(fs.readFileSync(path.join(userDir, translatedChat))).toEqual(
            fs.readFileSync(path.join(TEMPLATE, translatedChat)),
        );

        // Zoë's card has only the V1-era subset of the V2 fields, so the V2 validator refuses to write it back.
        // SillyTavern 1.19.1 does the same. The UI saves it through /api/characters/edit, which fills the fields in.
        expect(mergeResults).toEqual({
            'Bram.png': 'ok',
            'Cora.png': 'ok',
            'Flick.png': 'ok',
            'Mira.png': 'ok',
            'Nell.png': 'ok',
            'Old Tom.png': 'ok',
            'Vela.png': 'ok',
            'Wren.png': 'ok',
            'Zoë.png': { message: 'Validation failed for Zoë.png', error: 'spec' },
        });

        for (const group of await api.postJson<Group[]>('/api/groups/all')) {
            await api.postJson('/api/groups/edit', group);
            for (const chatId of group.chats) {
                const chat = await api.postJson('/api/chats/group/get', { id: chatId });
                await api.postJson('/api/chats/group/save', { id: chatId, chat });
            }
        }

        const changes = normalize(diffDataStates(startupState, await readDataState(userDir))) as Changes;
        // New chat backups keep whole chats: check which were written, not their contents.
        for (const file of Object.keys(changes).filter((x) => x.startsWith('backups/') && changes[x].added)) {
            changes[file] = { added: '(backup, not compared)' };
        }
        delete changes['stats.json'];

        expect(getUnexplained(changes, ROUNDTRIP_CHANGES)).toEqual([]);
        expectJsonSnapshot(changes, path.join(EXPECTED, 'roundtrip-changes.json'));

        // Wren's picture is in the form the server writes, so a save does not encode it again: its picture data
        // keeps its bytes. Encoding it again would give the same pixels in other bytes.
        const readPictureData = (file: string): string[] =>
            extract(new Uint8Array(fs.readFileSync(file)))
                .filter((chunk) => chunk.name === 'IDAT')
                .map((chunk) => Buffer.from(chunk.data).toString('hex'));
        expect(readPictureData(path.join(userDir, 'characters', 'Wren.png'))).toEqual(
            readPictureData(path.join(TEMPLATE, 'characters', 'Wren.png')),
        );
    }, 60_000);

    describe('imports', () => {
        const imports = [
            ['Juniper (V1).json', 'json'],
            ['Juniper (V2).json', 'json'],
            ['Juniper (V3).json', 'json'],
            ['Kestrel.charx', 'charx'],
            ['Pip.byaf', 'byaf'],
            ['../default-user/characters/Old Tom.png', 'png'],
            ['../default-user/characters/Mira.png', 'png'],
            ['../default-user/characters/Vela.png', 'png'],
            ['../default-user/characters/Nell.png', 'png'],
            ['../default-user/characters/Flick.png', 'png'],
        ];

        test.each(imports)(
            'imports %s',
            async (file, type) => {
                const before = await readDataState(userDir);

                const form = new FormData();
                const bytes = fs.readFileSync(path.join(IMPORTS, file));
                form.append('avatar', new Blob([bytes]), path.basename(file));
                form.append('file_type', type);
                form.append('user_name', 'Ivy');
                const result = await api.postJson<{ file_name: string; error?: unknown }>(
                    '/api/characters/import',
                    form,
                );
                expect(result.error).toBeUndefined();

                const card = await api.postJson<Record<string, unknown>>('/api/characters/get', {
                    avatar_url: `${result.file_name}.png`,
                });
                delete card.json_data;
                delete card.date_added;
                delete card.date_last_chat;
                delete card.chat_size;

                const created = diffDataStates(before, await readDataState(userDir));
                const snapshot = normalize({ file_name: result.file_name, card, created });
                const snapshotName = path.basename(file).replace(/\.\w+$/, '') + ` (${type}).json`;
                expectJsonSnapshot(snapshot, path.join(EXPECTED, 'imports', snapshotName));
            },
            30_000,
        );
    });
});
