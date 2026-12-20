import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Buffer } from 'node:buffer';

import fetch, { type Response } from 'node-fetch';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';

import type { UserDirectoryList } from '../users.ts';
import type { TavernCardV2 } from '../types/spec-v2.ts';
import { type Context, createRouter, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';
import { getConfigValue, color, setPermissionsSync, isValidUrl } from '../util.ts';
import { write } from '../character-card-parser.ts';
import { serverDirectory } from '../server-directory.ts';
import { toCardPicture } from '../images.ts';
import { DEFAULT_AVATAR_PATH } from '../constants.ts';

const contentDirectory = path.join(serverDirectory, 'default/content');
const scaffoldDirectory = path.join(serverDirectory, 'default/scaffold');

const WHITELIST_GENERIC_URL_DOWNLOAD_SOURCES = getConfigValue<string[]>('whitelistImportDomains', []);
const USER_AGENT = 'SillyTavern';

type ContentScope = 'user' | 'global';
type ContentItem = {
    filename: string;
    type: string;
    folder: string;
};

export const CONTENT_TYPES = {
    SETTINGS: 'settings',
    CHARACTER: 'character',
    SPRITES: 'sprites',
    BACKGROUND: 'background',
    WORLD: 'world',
    AVATAR: 'avatar',
    THEME: 'theme',
    WORKFLOW: 'workflow',
    OPENAI_PRESET: 'openai_preset',
    QUICK_REPLIES: 'quick_replies',
    REASONING: 'reasoning',
    ERROR_PAGE: 'error_page',
    STYLESHEET: 'stylesheet',
};

/** Global files are shared across users. */
function getScopeByType(type: string): ContentScope {
    return type === CONTENT_TYPES.ERROR_PAGE || type === CONTENT_TYPES.STYLESHEET ? 'global' : 'user';
}

/** Gets the default presets from the content directory. */
export function getDefaultPresets(directories: UserDirectoryList) {
    try {
        return getContentIndex()
            .user.filter(({ type }) => type.endsWith('_preset') || type === CONTENT_TYPES.REASONING)
            .map(({ filename, type }) => ({
                filename,
                name: path.parse(filename).name,
                folder: getUserTargetByType(type, directories),
            }));
    } catch (err) {
        console.warn('Failed to get default presets', err);
        return [];
    }
}

/** Gets a default JSON file from the content directory. */
export function getDefaultPresetFile(filename: string): object | null {
    try {
        const contentPath = path.join(contentDirectory, filename);

        if (!fs.existsSync(contentPath)) {
            return null;
        }

        const fileContent = fs.readFileSync(contentPath, 'utf8');
        return JSON.parse(fileContent);
    } catch (err) {
        console.warn(`Failed to get default file ${filename}`, err);
        return null;
    }
}

/**
 * Seeds content from a content index into a target location.
 * @param resolveTarget Function to resolve the target directory for a content type
 * @param forceCategories List of categories to force check (even if content check is skipped)
 */
function seedContent(
    contentIndex: ContentItem[],
    contentLogPath: string,
    resolveTarget: (type: string) => string | null,
    forceCategories?: string[],
): boolean {
    let anyContentAdded = false;
    const contentLog = getContentLog(contentLogPath);

    for (const contentItem of contentIndex) {
        if (contentLog.includes(contentItem.filename) && !forceCategories?.includes(contentItem.type)) {
            continue;
        }

        const contentPath = path.join(contentItem.folder, contentItem.filename);

        if (!fs.existsSync(contentPath)) {
            console.warn(`Content file ${contentItem.filename} is missing`);
            continue;
        }

        const contentTarget = resolveTarget(contentItem.type);

        if (!contentTarget) {
            console.warn(`Content file ${contentItem.filename} has unknown type ${contentItem.type}`);
            continue;
        }

        const basePath = path.parse(contentItem.filename).base;
        const targetPath = path.join(contentTarget, basePath);
        contentLog.push(contentItem.filename);

        if (fs.existsSync(targetPath)) {
            console.warn(`Content file ${contentItem.filename} already exists in ${contentTarget}`);
            continue;
        }

        fs.mkdirSync(contentTarget, { recursive: true });
        fs.cpSync(contentPath, targetPath, { recursive: true, force: false });
        setPermissionsSync(targetPath);
        console.info(`Content file ${contentItem.filename} copied to ${contentTarget}`);
        anyContentAdded = true;
    }

    writeFileAtomicSync(contentLogPath, contentLog.join('\n'));
    return anyContentAdded;
}

/**
 * Seeds content for a user.
 * @param forceCategories List of categories to force check (even if content check is skipped)
 */
async function seedContentForUser(
    contentIndex: ContentItem[],
    directories: UserDirectoryList,
    forceCategories: string[],
): Promise<boolean> {
    if (!fs.existsSync(directories.root)) {
        fs.mkdirSync(directories.root, { recursive: true });
    }

    const contentLogPath = path.join(directories.root, 'content.log');
    return seedContent(contentIndex, contentLogPath, (type) => getUserTargetByType(type, directories), forceCategories);
}

/** Seeds global content that is not user-specific, such as error pages. */
async function seedGlobalContent(contentIndex: ContentItem[]): Promise<boolean> {
    const contentLogPath = path.join(globalThis.DATA_ROOT, 'content.log');
    return seedContent(contentIndex, contentLogPath, getGlobalTargetByType);
}

/**
 * Checks for new content and seeds it for all users.
 * @param forceCategories List of categories to force check (even if content check is skipped)
 */
export async function checkForNewContent(
    directoriesList: UserDirectoryList[],
    forceCategories: string[] = [],
): Promise<void> {
    try {
        const contentCheckSkip = getConfigValue('skipContentCheck', false, 'boolean');
        if (contentCheckSkip && forceCategories.length === 0) {
            return;
        }

        const index = getContentIndex();
        let anyContentAdded = await seedGlobalContent(index.global);
        for (const directories of directoriesList) {
            if (await seedContentForUser(index.user, directories, forceCategories)) {
                anyContentAdded = true;
            }
        }

        if (anyContentAdded && !contentCheckSkip && forceCategories.length === 0) {
            console.info();
            console.info(
                `${color.blue("If you don't want to receive content updates in the future, set")} ${color.yellow('skipContentCheck')} ${color.blue('to true in the config.yaml file.')}`,
            );
            console.info();
        }
    } catch (err) {
        console.error('Content check failed', err);
    }
}

/** Scaffold entries come first so a local file takes precedence over bundled content. */
function getContentIndex(): Record<ContentScope, ContentItem[]> {
    const index: Record<ContentScope, ContentItem[]> = { user: [], global: [] };
    for (const folder of [scaffoldDirectory, contentDirectory]) {
        const indexPath = path.join(folder, 'index.json');
        if (!fs.existsSync(indexPath)) continue;

        const items: Omit<ContentItem, 'folder'>[] = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
        if (!Array.isArray(items)) continue;
        for (const item of items) {
            const scope = getScopeByType(item.type);
            index[scope].push({ ...item, folder });
        }
    }
    return index;
}

/** Gets the target directory for the specified asset type. */
function getUserTargetByType(type: string, directories: UserDirectoryList): string | null {
    switch (type) {
        case CONTENT_TYPES.SETTINGS:
            return directories.root;
        case CONTENT_TYPES.CHARACTER:
        case CONTENT_TYPES.SPRITES:
            return directories.characters;
        case CONTENT_TYPES.BACKGROUND:
            return directories.backgrounds;
        case CONTENT_TYPES.WORLD:
            return directories.worlds;
        case CONTENT_TYPES.AVATAR:
            return directories.avatars;
        case CONTENT_TYPES.THEME:
            return directories.themes;
        case CONTENT_TYPES.WORKFLOW:
            return directories.comfyWorkflows;
        case CONTENT_TYPES.OPENAI_PRESET:
            return directories.openAI_Settings;
        case CONTENT_TYPES.QUICK_REPLIES:
            return directories.quickreplies;
        case CONTENT_TYPES.REASONING:
            return directories.reasoning;
        default:
            return null;
    }
}

/** Gets the target directory for global content types. */
function getGlobalTargetByType(type: string): string | null {
    switch (type) {
        case CONTENT_TYPES.ERROR_PAGE:
            return path.join(globalThis.DATA_ROOT, '_errors');
        case CONTENT_TYPES.STYLESHEET:
            return path.join(globalThis.DATA_ROOT, '_css');
        default:
            return null;
    }
}

/** Gets the content log from the content log file. */
function getContentLog(contentLogPath: string): string[] {
    if (!fs.existsSync(contentLogPath)) {
        return [];
    }

    const contentLogText = fs.readFileSync(contentLogPath, 'utf8');
    return contentLogText.split('\n');
}

type ImportType = 'character' | 'lorebook';
type ImportedFile = { buffer: Buffer<ArrayBuffer>; fileName: string; fileType: string | null };

type CardData = TavernCardV2['data'];
type ChubDefinition = Partial<
    Pick<
        CardData,
        | 'description'
        | 'personality'
        | 'scenario'
        | 'system_prompt'
        | 'post_history_instructions'
        | 'alternate_greetings'
        | 'extensions'
    >
> & {
    name: string;
    tavern_personality?: string;
    first_message?: string;
    example_dialogs?: string;
    embedded_lorebook?: CardData['character_book'];
};
type PerchanceCharacter = {
    avatar?: { url?: string };
    name?: string;
    roleInstruction?: string;
    metaTitle?: string;
    metaDescription?: string;
    reminderMessage?: string;
    uuid?: string;
    folderPath?: string;
    folderName?: string;
    customData?: unknown;
};

async function downloadChubLorebook(id: string): Promise<ImportedFile> {
    const [lorebooks, creatorName, projectName] = id.split('/');
    const result = await fetch(`https://api.chub.ai/api/${lorebooks}/${creatorName}/${projectName}`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });

    if (!result.ok) {
        const text = await result.text();
        console.error('Chub returned error', result.statusText, text);
        throw new Error('Failed to fetch lorebook metadata');
    }

    const metadata = (await result.json()) as { node?: { id?: number | string } };
    const projectId = metadata.node?.id;

    if (!projectId) {
        throw new Error('Project ID not found in lorebook metadata');
    }

    const downloadUrl = `https://api.chub.ai/api/v4/projects/${projectId}/repository/files/raw%252Fsillytavern_raw.json/raw`;
    const downloadResult = await fetch(downloadUrl, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });

    if (!downloadResult.ok) {
        const text = await downloadResult.text();
        console.error('Chub returned error', downloadResult.statusText, text);
        throw new Error('Failed to download lorebook');
    }

    const buffer = Buffer.from(await downloadResult.arrayBuffer());
    const fileName = `${sanitize(projectName)}.json`;
    const fileType = downloadResult.headers.get('content-type');

    return { buffer, fileName, fileType };
}

async function downloadChubCharacter(id: string): Promise<ImportedFile> {
    const [creatorName, projectName] = id.split('/');
    const result = await fetch(`https://api.chub.ai/api/characters/${creatorName}/${projectName}?full=true`, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    });

    if (!result.ok) {
        const text = await result.text();
        console.error('Chub returned error', result.statusText, text);
        throw new Error('Failed to fetch character metadata');
    }

    const metadata = (await result.json()) as {
        node: { definition: ChubDefinition; topics?: string[]; max_res_url?: string };
    };
    const { definition, topics } = metadata.node;

    const characterCard = {
        data: {
            name: definition.name,
            description: definition.personality,
            personality: definition.tavern_personality,
            scenario: definition.scenario,
            first_mes: definition.first_message,
            mes_example: definition.example_dialogs,
            creator_notes: definition.description,
            system_prompt: definition.system_prompt,
            post_history_instructions: definition.post_history_instructions,
            alternate_greetings: definition.alternate_greetings,
            tags: topics,
            creator: creatorName,
            character_version: '',
            character_book: definition.embedded_lorebook,
            extensions: definition.extensions,
        },
        spec: 'chara_card_v2',
        spec_version: '2.0',
    } satisfies Pick<TavernCardV2, 'spec' | 'spec_version'> & { data: Partial<CardData> };

    const defaultAvatarPath = path.join(serverDirectory, DEFAULT_AVATAR_PATH);
    let imageBuffer = fs.readFileSync(defaultAvatarPath);

    const imageUrl = metadata.node.max_res_url;

    if (imageUrl) {
        const downloadResult = await fetch(imageUrl);
        if (downloadResult.ok) {
            imageBuffer = Buffer.from(await downloadResult.arrayBuffer());
        }
    }

    const buffer = write(imageBuffer, JSON.stringify(characterCard));
    const fileName = `${sanitize(characterCard.data.name)}.png`;
    const fileType = 'image/png';

    return { buffer, fileName, fileType };
}

/** Downloads a character card from the Pygsite. */
async function downloadPygmalionCharacter(id: string): Promise<ImportedFile> {
    const result = await fetch(`https://server.pygmalion.chat/api/export/character/${id}/v2`);

    if (!result.ok) {
        const text = await result.text();
        console.error('Pygsite returned error', result.status, text);
        throw new Error('Failed to download character');
    }

    const jsonData = (await result.json()) as { character?: { data?: { avatar?: string } } };
    const characterData = jsonData?.character;

    if (!characterData || typeof characterData !== 'object') {
        console.error('Pygsite returned invalid character data', jsonData);
        throw new Error('Failed to download character');
    }

    try {
        const avatarUrl = characterData?.data?.avatar;

        if (!avatarUrl) {
            console.error('Pygsite character does not have an avatar', characterData);
            throw new Error('Failed to download avatar');
        }

        const avatarResult = await fetch(avatarUrl);
        const avatarBuffer = Buffer.from(await avatarResult.arrayBuffer());

        const cardBuffer = write(avatarBuffer, JSON.stringify(characterData));

        return {
            buffer: cardBuffer,
            fileName: `${sanitize(id)}.png`,
            fileType: 'image/png',
        };
    } catch (e) {
        console.error('Failed to download avatar, using JSON instead', e);
        return {
            buffer: Buffer.from(JSON.stringify(jsonData)),
            fileName: `${sanitize(id)}.json`,
            fileType: 'application/json',
        };
    }
}

function parseChubUrl(str: string): { id: string; type: ImportType } | null {
    const splitStr = str.split('/');

    let domainIndex = -1;

    splitStr.forEach((part, index) => {
        if (
            part === 'www.chub.ai' ||
            part === 'chub.ai' ||
            part === 'www.characterhub.org' ||
            part === 'characterhub.org'
        ) {
            domainIndex = index;
        }
    });

    const cleanUrl = domainIndex !== -1 ? splitStr.slice(domainIndex + 1) : splitStr;
    const length = cleanUrl.length;

    if (length < 2) {
        return null;
    }

    const firstPart = cleanUrl[0].toLowerCase();

    if (firstPart === 'characters' || firstPart === 'lorebooks') {
        const type = firstPart === 'characters' ? 'character' : 'lorebook';
        const id = type === 'character' ? cleanUrl.slice(1).join('/') : cleanUrl.join('/');
        return {
            id,
            type,
        };
    } else if (length === 2) {
        return {
            id: cleanUrl.join('/'),
            type: 'character',
        };
    }

    return null;
}

// Warning: Some characters might not exist in JannyAI.me
async function downloadJannyCharacter(uuid: string): Promise<ImportedFile> {
    // This endpoint is being guarded behind Bot Fight Mode of Cloudflare
    // So hosted ST on Azure/AWS/GCP/Collab might get blocked by IP
    // Should work normally on self-host PC/Android
    const result = await fetch('https://api.jannyai.com/api/v1/download', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            characterId: uuid,
        }),
    });

    if (result.ok) {
        const downloadResult = (await result.json()) as { status: string; downloadUrl: string };
        if (downloadResult.status === 'ok') {
            const imageResult = await fetch(downloadResult.downloadUrl);
            const buffer = Buffer.from(await imageResult.arrayBuffer());
            const fileName = `${sanitize(uuid)}.png`;
            const fileType = imageResult.headers.get('content-type');

            return { buffer, fileName, fileType };
        } else {
            console.error('Janny failed to download', downloadResult);
        }
    } else {
        console.error('Janny returned error', result.statusText, await result.text());
    }

    throw new Error('Failed to download character');
}

//Download Character Cards from AICharactersCards.com (AICC) API.
async function downloadAICCCharacter(id: string): Promise<ImportedFile> {
    const apiURL = `https://aicharactercards.com/wp-json/pngapi/v1/image/${id}`;
    try {
        const response = await fetch(apiURL);
        if (!response.ok) {
            throw new Error(`Failed to download character: ${response.statusText}`);
        }

        const contentType = response.headers.get('content-type') || 'image/png'; // Default to 'image/png' if header is missing
        const buffer = Buffer.from(await response.arrayBuffer());
        const fileName = `${sanitize(id)}.png`; // Assuming PNG, but adjust based on actual content or headers

        return {
            buffer,
            fileName,
            fileType: contentType,
        };
    } catch (error) {
        console.error('Error downloading character:', error);
        throw error;
    }
}

/** Parses an aicharactercards URL to extract the path. */
function parseAICC(url: string): string | null {
    try {
        // AICC accepts full URLs and raw paths. The final two segments are the author and character.
        const pathname = isValidUrl(url) ? new URL(url).pathname : url;
        const parts = pathname.split('/').filter(Boolean);
        if (parts.length >= 2) {
            return parts.slice(-2).join('/');
        }
    } catch (e) {
        console.error('Error parsing AICC URL:', e);
    }
    return null;
}

/** Download character card from generic url. */
async function downloadGenericPng(url: string): Promise<ImportedFile | null> {
    try {
        const result = await fetch(url);

        if (result.ok) {
            const buffer = Buffer.from(await result.arrayBuffer());
            let fileName = sanitize(result.url.split('?')[0].split('/').reverse()[0]);
            const contentType = result.headers.get('content-type') || 'image/png';

            // The `importCharacter()` function detects the MIME (content-type) of the file
            // using its file extension. The problem is that not all third-party APIs serve
            // their cards with a `.png` extension. To support more third-party sites,
            // dynamically append the `.png` extension to the filename if it doesn't
            // already have a file extension.
            if (contentType === 'image/png') {
                const ext = fileName.match(/\.(\w+)$/); // Same regex used by `importCharacter()`
                if (!ext) {
                    fileName += '.png';
                }
            }

            return {
                buffer,
                fileName,
                fileType: contentType,
            };
        }
    } catch (error) {
        console.error('Error downloading file: ', error);
        throw error;
    }
    return null;
}

/** Parse Risu Realm URL to extract the UUID. */
function parseRisuUrl(url: string): string | null {
    // Example: https://realm.risuai.net/character/7adb0ed8d81855c820b3506980fb40f054ceef010ff0c4bab73730c0ebe92279
    // or https://realm.risuai.net/character/7adb0ed8-d818-55c8-20b3-506980fb40f0
    const pattern = /^https?:\/\/realm\.risuai\.net\/character\/([a-f0-9-]+)\/?$/i;
    const match = url.match(pattern);
    return match ? match[1] : null;
}

/** Download RisuAI character card */
async function downloadRisuCharacter(uuid: string): Promise<ImportedFile> {
    const result = await fetch(`https://realm.risuai.net/api/v1/download/png-v3/${uuid}?non_commercial=true`);

    if (!result.ok) {
        const text = await result.text();
        console.error('RisuAI returned error', result.statusText, text);
        throw new Error('Failed to download character');
    }

    const buffer = Buffer.from(await result.arrayBuffer());
    const fileName = `${sanitize(uuid)}.png`;
    const fileType = 'image/png';

    return { buffer, fileName, fileType };
}

/** Check if the given string is a valid Perchance UUID. */
function isPerchanceUUID(uuid: string): boolean {
    if (!uuid) {
        return false;
    }

    //example: Personality_Advisor~6903e991c90fd1dba52c036d917e99c6.gz
    //charactername~uuid.gz

    const uuidRegex = /^\w+~[a-f0-9]{32}\.gz$/;
    return uuidRegex.test(uuid);
}

/** Parse Perchance URL to extract the character slug. */
function parsePerchanceSlug(url: string): string {
    // Example: https://perchance.org/ai-character-chat?data=Personality_Advisor~6903e991c90fd1dba52c036d917e99c6.gz
    // or: Personality_Advisor~6903e991c90fd1dba52c036d917e99c6.gz
    return url.split('~')[1] || '';
}

/** Download Perchance character card */
async function downloadPerchanceCharacter(slug: string): Promise<ImportedFile | null> {
    // example of slug
    // 6903e991c90fd1dba52c036d917e99c6.gz
    const perchanceBaseURL = 'https://user.uploads.dev/file';

    try {
        const charURL = `${perchanceBaseURL}/${slug}`;
        console.log('Downloading Perchance character from URL:', charURL);
        const result = await fetch(charURL, {
            headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
        });

        //decompress gzipped content
        if (result.ok) {
            const perchanceChar = await extractPerchanceCharacterFromGz(result);

            const avatarUrl = perchanceChar.avatar?.url;

            //check if avatarURL is a base64 of any image type
            const isAvatarBase64 = Boolean(avatarUrl && avatarUrl.startsWith('data:image/'));

            const charData: CardData = {
                name: perchanceChar.name || 'Unnamed Perchance Character',
                first_mes: '',
                tags: [],
                description: perchanceChar.roleInstruction || '',
                creator: perchanceChar.metaTitle || '',
                creator_notes: perchanceChar.metaDescription || '',
                alternate_greetings: [],
                character_version: '',
                mes_example: '',
                post_history_instructions: '',
                system_prompt: '',
                scenario: '',
                personality: perchanceChar.reminderMessage || '',
                extensions: {
                    perchance_data: {
                        slug,
                        char_url: charURL,
                        uuid: perchanceChar.uuid || null,
                        avatar_url: isAvatarBase64 ? null : avatarUrl || null,
                        folder_path: perchanceChar.folderPath || null,
                        folder_name: perchanceChar.folderName || null,
                        custom_data: perchanceChar.customData || {},
                    },
                },
            };

            const avatarBuffer = await fetchPerchanceAvatar(avatarUrl, isAvatarBase64);

            // Character card
            const buffer = write(
                avatarBuffer,
                JSON.stringify({
                    spec: 'chara_card_v2',
                    spec_version: '2.0',
                    data: charData,
                }),
            );

            const fileName = `${charData.name}.png`;
            const fileType = 'image/png';

            return { buffer, fileName, fileType };
        }
    } catch (error) {
        console.error('Error downloading character:', error);
        throw error;
    }
    return null;
}

/**
 * Extracts Perchance character data from a gzipped response.
 * @param result Fetch response containing gzipped character data
 * @throws If the character data is invalid or missing required fields
 */
async function extractPerchanceCharacterFromGz(result: Response): Promise<PerchanceCharacter> {
    const compressedBuffer = await result.arrayBuffer();
    const decompressedBuffer = zlib.gunzipSync(compressedBuffer);

    // inside the gz file, there is a file of the same name without extensions, but it is a json file

    if (!decompressedBuffer || decompressedBuffer.length === 0) {
        console.error('Perchance character data is empty or invalid');
        throw new Error('Failed to download character: Invalid Perchance character data');
    }

    // Parse the decompressed JSON
    const perchanceCharData: { addCharacter?: PerchanceCharacter } = JSON.parse(decompressedBuffer.toString());

    if (!perchanceCharData?.addCharacter) {
        console.error('Perchance character data is missing addCharacter field', perchanceCharData);
        throw new Error('Failed to download character: Invalid Perchance character data');
    }

    return perchanceCharData.addCharacter;
}

/**
 * Fetches the avatar from Perchance URL or uses a default avatar if not available.
 * @param isAvatarBase64 Flag indicating if the avatar URL is a base64 string
 */
async function fetchPerchanceAvatar(avatarUrl: string | undefined, isAvatarBase64: boolean): Promise<Buffer> {
    const defaultAvatarPath = path.join(serverDirectory, DEFAULT_AVATAR_PATH);
    const defaultAvatarBuffer = fs.readFileSync(defaultAvatarPath);

    if (!avatarUrl || (!isAvatarBase64 && !isValidUrl(avatarUrl))) {
        console.warn(
            'Perchance character does not have an avatar, it is not base64, or it is an invalid url, using default avatar',
        );
        return defaultAvatarBuffer;
    }

    if (isAvatarBase64) {
        // check if avatarUrl is a png
        const isPng = avatarUrl.startsWith('data:image/png;base64,');
        const base64 = avatarUrl.split(',')[1];
        const buffer = Buffer.from(base64, 'base64');

        if (isPng) {
            return buffer;
        } else {
            console.debug('Perchance character avatar is not PNG, converting to PNG...');
            return await toCardPicture(buffer);
        }
    }

    // Fetch avatar from URL
    console.log('Fetching Perchance avatar from URL:', avatarUrl);
    const avatarResponse = await fetch(avatarUrl, { headers: { 'User-Agent': USER_AGENT } });

    if (avatarResponse.ok) {
        const avatarContentType = avatarResponse.headers.get('content-type');
        const avatarBuffer = Buffer.from(await avatarResponse.arrayBuffer());

        if (avatarContentType === 'image/png') {
            return avatarBuffer;
        } else {
            console.debug(`Perchance character avatar is not PNG: ${avatarContentType}. Converting to PNG...`);
            return await toCardPicture(avatarBuffer);
        }
    }

    console.error('Failed to fetch Perchance avatar:', avatarResponse.statusText);
    const isPerchanceOrgFileUploader = avatarUrl.includes('https://user-uploads.perchance.org');

    if (isPerchanceOrgFileUploader) {
        console.warn(
            'Files from https://user-uploads.perchance.org are sometimes blocked by CloudFlare, try reuploading it in https://perchance.org/upload to get the new link from https://user-uploads.dev instead.',
        );
    }

    console.warn('You can also download the avatar manually and assign it to the character:', avatarUrl);
    return defaultAvatarBuffer;
}

/** @returns UUID of the character */
function getUuidFromUrl(url: string): string | null {
    // Extract UUID from URL
    const uuidRegex = /[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/;
    const matches = url.match(uuidRegex);

    return matches?.[0] ?? null;
}

/** Filter to get the domain host of a url instead of a blanket string search. */
export function getHostFromUrl(url: string): string {
    try {
        const urlObj = new URL(url);
        return urlObj.hostname;
    } catch {
        return '';
    }
}

/** Checks if host is part of generic download source whitelist. */
export function isHostWhitelisted(host: string): boolean {
    return WHITELIST_GENERIC_URL_DOWNLOAD_SOURCES.includes(host);
}

/** Keep existing attachment names unless they exceed the Latin-1 range of HTTP headers. */
function attachmentName(name: string) {
    if (!/[\u0100-\u{10FFFF}]/u.test(name)) {
        return `filename="${name}"`;
    }

    // RFC 8187 excludes these characters even though encodeURIComponent leaves them alone.
    const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16));
    return `filename*=UTF-8''${encoded}`;
}

/** The browser chooses the importer by the custom header and the file extension. */
function sendImport(c: Context, file: ImportedFile, type: ImportType, fileName: string = file.fileName) {
    let contentType = file.fileType || 'application/octet-stream';
    // Match the charset Express added when setting a provider's media type.
    if (/^(text\/|application\/(javascript|json))/.test(contentType) && !/;\s*charset\s*=/.test(contentType)) {
        contentType += '; charset=utf-8';
    }
    return c.body(file.buffer, 200, {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; ${attachmentName(fileName)}`,
        'X-Custom-Content-Type': type,
    });
}

export const router = createRouter();

router.post('/importurl', async (c) => {
    const url = getBody<'POST /api/content/importurl'>(c).url;
    if (!url) {
        return sendStatus(c, 400);
    }

    try {
        const host = getHostFromUrl(url);
        let result: ImportedFile | null;
        let type: ImportType = 'character';

        const isChub = host.includes('chub.ai') || host.includes('characterhub.org');
        const isJannyContent = host.includes('janitorai');
        const isPygmalionContent = host.includes('pygmalion.chat');
        const isAICharacterCardsContent = host.includes('aicharactercards.com');
        const isRisu = host.includes('realm.risuai.net');
        const isPerchance = host.includes('perchance.org');
        const isGeneric = isHostWhitelisted(host);

        if (isPygmalionContent) {
            const uuid = getUuidFromUrl(url);
            if (!uuid) {
                return sendStatus(c, 404);
            }

            result = await downloadPygmalionCharacter(uuid);
        } else if (isJannyContent) {
            const uuid = getUuidFromUrl(url);
            if (!uuid) {
                return sendStatus(c, 404);
            }

            result = await downloadJannyCharacter(uuid);
        } else if (isAICharacterCardsContent) {
            const AICCParsed = parseAICC(url);
            if (!AICCParsed) {
                return sendStatus(c, 404);
            }
            result = await downloadAICCCharacter(AICCParsed);
        } else if (isChub) {
            const chubParsed = parseChubUrl(url);

            if (chubParsed?.type === 'character') {
                console.info('Downloading chub character:', chubParsed.id);
                result = await downloadChubCharacter(chubParsed.id);
            } else if (chubParsed?.type === 'lorebook') {
                type = 'lorebook';
                console.info('Downloading chub lorebook:', chubParsed.id);
                result = await downloadChubLorebook(chubParsed.id);
            } else {
                return sendStatus(c, 404);
            }
        } else if (isRisu) {
            const uuid = parseRisuUrl(url);
            if (!uuid) {
                return sendStatus(c, 404);
            }

            result = await downloadRisuCharacter(uuid);
        } else if (isPerchance) {
            const perchanceSlug = parsePerchanceSlug(url);
            if (!perchanceSlug) {
                return sendStatus(c, 404);
            }
            result = await downloadPerchanceCharacter(perchanceSlug);
        } else if (isGeneric) {
            console.info('Downloading from generic url:', url);
            result = await downloadGenericPng(url);
        } else {
            console.error(
                `Received an import for "${host}", but site is not whitelisted. This domain must be added to the config key "whitelistImportDomains" to allow import from this source.`,
            );
            return sendStatus(c, 404);
        }

        if (!result) {
            return sendStatus(c, 404);
        }

        return sendImport(c, result, type, encodeURI(result.fileName));
    } catch (error) {
        console.error('Importing custom content failed', error);
        return sendStatus(c, 500);
    }
});

router.post('/importuuid', async (c) => {
    const uuid = getBody<'POST /api/content/importuuid'>(c).url;
    if (!uuid) {
        return sendStatus(c, 400);
    }

    try {
        let result: ImportedFile | null;

        const isJanny = uuid.includes('_character');
        const isPygmalion = !isJanny && uuid.length == 36;
        const isAICC = uuid.startsWith('AICC/');
        const isPerchance = isPerchanceUUID(uuid);
        const uuidType = uuid.includes('lorebook') ? 'lorebook' : 'character';

        if (isPygmalion) {
            console.info('Downloading Pygmalion character:', uuid);
            result = await downloadPygmalionCharacter(uuid);
        } else if (isJanny) {
            console.info('Downloading Janitor character:', uuid.split('_')[0]);
            result = await downloadJannyCharacter(uuid.split('_')[0]);
        } else if (isAICC) {
            const [, author, card] = uuid.split('/');
            console.info('Downloading AICC character:', `${author}/${card}`);
            result = await downloadAICCCharacter(`${author}/${card}`);
        } else if (isPerchance) {
            console.info('Downloading Perchance character:', uuid);
            const parsedUuid = parsePerchanceSlug(uuid);
            result = await downloadPerchanceCharacter(parsedUuid);
        } else if (uuidType === 'lorebook') {
            console.info('Downloading chub lorebook:', uuid);
            result = await downloadChubLorebook(uuid);
        } else {
            console.info('Downloading chub character:', uuid);
            result = await downloadChubCharacter(uuid);
        }

        if (!result) {
            throw new Error('Failed to download content');
        }

        return sendImport(c, result, uuidType);
    } catch (error) {
        console.error('Importing custom content failed', error);
        return sendStatus(c, 500);
    }
});
