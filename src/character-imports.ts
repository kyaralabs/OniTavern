import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';

import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import yaml from 'yaml';

import { cardDetails } from '../shared/contracts/character.ts';
import { ByafParser, type ByafScenario } from './byaf.ts';
import { CharXParser, persistCharXAssets } from './charx.ts';
import { parse } from './character-card-parser.ts';
import { type Character, convertToV2, readFromV2, unsetPrivateFields } from './character-data.ts';
import { writeCharacterData } from './character-storage.ts';
import { DEFAULT_AVATAR_PATH } from './constants.ts';
import { importRisuSprites } from './endpoints/sprites.ts';
import type { Visitor } from './routing.ts';
import type { UserDirectoryList } from './users.ts';
import { clientRelativePath, getUniqueName, humanizedDateTime, sanitizeSafeCharacterReplacements } from './util.ts';

type ImportOptions = { preservedFileName?: string; userName?: string | null; requireReadable: boolean };

/** JSON and YAML carry no picture. On replacement, edit the card in the existing picture. */
async function writeTextCard(card: Character, name: string, user: Visitor, preservedFileName?: string) {
    const fileName = preservedFileName || (await getPngName(name, user.directories));
    const avatar = `${fileName}.png`;
    const image = preservedFileName ? path.join(user.directories.characters, avatar) : DEFAULT_AVATAR_PATH;
    await writeCharacterData(image, JSON.stringify(card), avatar, user, { stored: !!preservedFileName });
    return fileName;
}

async function importFromYaml(uploadPath: string, user: Visitor, options: ImportOptions) {
    const fileText = fs.readFileSync(uploadPath, 'utf8');
    const yamlData: { name: string; context?: string; greeting?: string } = yaml.parse(fileText);
    console.info('Importing from YAML');
    yamlData.name = sanitize(yamlData.name);
    const char = convertToV2(
        {
            name: yamlData.name,
            description: yamlData.context ?? '',
            first_mes: yamlData.greeting ?? '',
            create_date: new Date().toISOString(),
            chat: `${yamlData.name} - ${humanizedDateTime()}`,
            personality: '',
            creatorcomment: '',
            avatar: 'none',
            mes_example: '',
            scenario: '',
            talkativeness: 0.5,
            creator: '',
            tags: '',
        },
        user.directories,
    );
    if (options.requireReadable) cardDetails.parse(char);
    return writeTextCard(char, yamlData.name, user, options.preservedFileName);
}

async function importFromCharX(uploadPath: string, user: Visitor, options: ImportOptions) {
    const parser = new CharXParser(fs.readFileSync(uploadPath));
    const { card, avatar, auxiliaryAssets, extractedBuffers } = await parser.parse();

    const processedCard = readFromV2(cleanName(card));
    unsetPrivateFields(processedCard);
    processedCard.create_date = new Date().toISOString();
    if (options.requireReadable) cardDetails.parse(processedCard);

    const fileName = options.preservedFileName || (await getPngName(processedCard.name, user.directories));
    // The sprite system looks up asset folders by character name.
    const characterFolder = processedCard.name;

    // The card first: its assets replace the ones the character already has, so they wait until it is saved.
    await writeCharacterData(avatar, JSON.stringify(processedCard), `${fileName}.png`, user);

    if (auxiliaryAssets.length > 0) {
        try {
            const summary = persistCharXAssets(auxiliaryAssets, extractedBuffers, user.directories, characterFolder);
            if (summary.sprites || summary.backgrounds || summary.misc) {
                console.log(
                    `CharX: Imported ${summary.sprites} sprite(s), ${summary.backgrounds} background(s), ${summary.misc} misc asset(s) for ${characterFolder}`,
                );
            }
        } catch (error) {
            console.warn(`CharX: Failed to persist auxiliary assets for ${characterFolder}`, error);
        }
    }

    return fileName;
}

async function importFromByaf(uploadPath: string, user: Visitor, options: ImportOptions) {
    const { userName, preservedFileName } = options;
    const data = await fs.promises.readFile(uploadPath);
    console.info('Importing from BYAF');

    const byafData = await new ByafParser(data).parse();
    const card = readFromV2(byafData.card);
    if (options.requireReadable) cardDetails.parse(card);
    const fileName =
        preservedFileName ||
        (await getPngName(
            sanitize(byafData.character.displayName || card.name, { replacement: sanitizeSafeCharacterReplacements }),
            user.directories,
        ));

    // Don't import chats and images if the character is being replaced or updated, instead of newly imported.
    if (!preservedFileName) {
        const createChatAsCurrentPersona = (scenario: ByafScenario) => {
            const chatName = sanitize(`${scenario.title || card.name} - ${humanizedDateTime()} imported.jsonl`, {
                replacement: sanitizeSafeCharacterReplacements,
            });
            const filePath = path.join(user.directories.chats, path.basename(fileName), chatName);
            const dir = path.dirname(filePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            writeFileAtomicSync(
                filePath,
                ByafParser.getChatFromScenario(scenario, userName, card.name, byafData.chatBackgrounds),
                'utf8',
            );
            console.log(`Created ${chatName} chat from BYAF import`);
            return chatName;
        };

        // Upload backgrounds
        for (const bg of byafData.chatBackgrounds) {
            const extension = path.extname(bg.paths[0]) || '.png';
            const baseName = `${path.basename(fileName)}_bg`;
            const filePath = path.join(user.directories.userImages, fileName);
            if (!fs.existsSync(filePath)) fs.mkdirSync(filePath, { recursive: true });
            const file = await freeImageName(baseName, filePath, extension);
            const target = path.join(filePath, `${file}${extension}`);
            writeFileAtomicSync(target, bg.data);
            bg.name = clientRelativePath(user.directories.root, target);
            console.log(`Created ${path.basename(target)} background from BYAF import`);
        }

        // Open the first imported chat instead of starting a new one.
        const [first] = byafData.scenarios.map(createChatAsCurrentPersona);
        if (first) card.chat = path.parse(first).name;

        // BYAF has no expressions, so the character's sprite folder can hold the alternate icons
        // for manual selection even though the UI cannot switch between them.
        const altImagesName = sanitize(card.name);
        for (const icon of altImagesName ? byafData.images.slice(1) : []) {
            const altImagesFolder = path.join(user.directories.characters, altImagesName);
            if (!fs.existsSync(altImagesFolder)) fs.mkdirSync(altImagesFolder, { recursive: true });
            const extension = path.extname(icon.filename) || '.png';
            const label = sanitize(icon.label, { replacement: sanitizeSafeCharacterReplacements }) || 'alt';
            const file = await freeImageName(label, altImagesFolder, extension);
            writeFileAtomicSync(path.join(altImagesFolder, `${file}${extension}`), icon.image);
            console.log(`Created ${file}${extension} alternate icon from BYAF import`);
        }
    }

    await writeCharacterData(byafData.images[0].image, JSON.stringify(card), `${fileName}.png`, user);

    return fileName;
}

type ImportedCard = Character & {
    creator_notes?: string;
    talkativeness?: number | string;
    // Pygmalion Notepad (Gradio) names these fields differently.
    char_name?: string;
    char_persona?: string;
    char_greeting?: string;
    example_dialogue?: string;
    world_scenario?: string;
};

function cleanCreatorNotes(card: ImportedCard) {
    if (card.creator_notes) card.creator_notes = card.creator_notes.replace("Creator's notes go here.", '');
}

function legacyCard(card: ImportedCard, name: string, directories: UserDirectoryList, gradio = false) {
    return convertToV2(
        {
            name,
            description: (gradio ? card.char_persona : card.description) ?? '',
            creatorcomment: card.creatorcomment ?? card.creator_notes ?? '',
            personality: gradio ? '' : (card.personality ?? ''),
            first_mes: (gradio ? card.char_greeting : card.first_mes) ?? '',
            avatar: 'none',
            chat: name + ' - ' + humanizedDateTime(),
            mes_example: (gradio ? card.example_dialogue : card.mes_example) ?? '',
            scenario: (gradio ? card.world_scenario : card.scenario) ?? '',
            create_date: new Date().toISOString(),
            talkativeness: card.talkativeness ?? 0.5,
            creator: card.creator ?? '',
            tags: card.tags ?? '',
        },
        directories,
    );
}

function cleanName(card: Character) {
    if (card.data?.name) card.data.name = sanitize(card.data.name);
    const name = card.data?.name || card.name;
    if (typeof name !== 'string') throw new Error('Input must be string');
    return Object.assign(card, { name: sanitize(name) });
}

async function importFromJson(uploadPath: string, user: Visitor, options: ImportOptions) {
    const card: ImportedCard = JSON.parse(fs.readFileSync(uploadPath, 'utf8'));

    if (card.spec !== undefined) {
        console.info(`Importing from ${card.spec} json`);
        unsetPrivateFields(card);
        const v2 = readFromV2(cleanName(card));
        v2.create_date = new Date().toISOString();
        if (options.requireReadable) cardDetails.parse(v2);
        importRisuSprites(user.directories, card);
        return writeTextCard(v2, v2.name, user, options.preservedFileName);
    }

    const gradio = card.name === undefined;
    const rawName = gradio ? card.char_name : card.name;
    if (rawName === undefined) return '';
    console.info(gradio ? 'Importing from gradio json' : 'Importing from v1 json');
    const name = sanitize(rawName);
    cleanCreatorNotes(card);
    const converted = legacyCard(card, name, user.directories, gradio);
    if (options.requireReadable) cardDetails.parse(converted);
    return writeTextCard(converted, name, user, options.preservedFileName);
}

async function importFromPng(uploadPath: string, user: Visitor, options: ImportOptions) {
    // The upload path is temporary. Only cache cards in their saved location.
    const card: ImportedCard = JSON.parse(await parse(uploadPath));
    const { name } = cleanName(card);
    const pngName = options.preservedFileName || (await getPngName(name, user.directories));

    let converted: Character;
    if (card.spec !== undefined) {
        console.info(`Found a ${card.spec} character file.`);
        unsetPrivateFields(card);
        converted = readFromV2(card);
        converted.create_date = new Date().toISOString();
    } else {
        console.info('Found a v1 character file.');
        cleanCreatorNotes(card);
        converted = legacyCard(card, name, user.directories);
    }

    if (options.requireReadable) cardDetails.parse(converted);
    if (card.spec !== undefined) importRisuSprites(user.directories, card);
    await writeCharacterData(uploadPath, JSON.stringify(converted), `${pngName}.png`, user);
    return pngName;
}

/** A rename also needs a free chats folder. A new card can inherit chats left by a deleted character. */
export function getPngName(file: string, directories: UserDirectoryList, { freeChats = false } = {}) {
    return freeImageName(sanitize(file), directories.characters, '.png', {
        card: true,
        chats: freeChats ? directories.chats : undefined,
    });
}

/**
 * Cards use Mira.png, Mira1.png, … and BYAF pictures use happy (1).png, happy (2).png, …
 * Check in batches so a long run of occupied names lets other requests run between batches.
 * The caller keeps its turn for this user's cards throughout.
 */
async function freeImageName(
    base: string,
    folder: string,
    extension: string,
    { card = false, chats }: { card?: boolean; chats?: string } = {},
) {
    const isTaken = (name: string) =>
        fs.existsSync(path.join(folder, name + extension)) ||
        (chats !== undefined && fs.existsSync(path.join(chats, name)));
    const batch = 256;
    for (let start = card ? 0 : 1; ; start += batch) {
        const name = getUniqueName(base, isTaken, {
            nameBuilder: card ? (stem, i) => (i === 0 ? stem : stem + i) : undefined,
            startIndex: start,
            maxTries: batch,
        });
        if (name !== null) return name;
        await setImmediate();
    }
}

export const formatImportFunctions = {
    yaml: importFromYaml,
    yml: importFromYaml,
    json: importFromJson,
    png: importFromPng,
    charx: importFromCharX,
    byaf: importFromByaf,
};
