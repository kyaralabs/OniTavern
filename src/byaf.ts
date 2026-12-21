import { promises as fsPromises } from 'node:fs';
import path from 'node:path';
import urlJoin from 'url-join';
import { z } from 'zod';
import { DEFAULT_AVATAR_PATH } from './constants.ts';
import { extractFileFromZipBuffer } from './util.ts';
import type { CharacterBook, TavernCardV2 } from './types/spec-v2.ts';

type ByafManifest = {
    characters: string[];
    scenarios: string[];
    author?: { name: string; backyardURL: string };
};

type ByafCharacter = {
    name: string;
    displayName: string;
    isNSFW: boolean;
    persona: string;
    loreItems: { key: string; value: string }[];
    images: { path: string; label: string }[];
};

type ByafMessage = { createdAt: string | number; text: string };
type ByafHumanMessage = ByafMessage & { type: 'human' };
type ByafAiMessage = { type: 'ai'; outputs: (ByafMessage & { activeTimestamp: string })[] };

export type ByafScenario = {
    title?: string;
    model?: string;
    formattingInstructions?: string;
    minP?: number;
    minPEnabled?: boolean;
    temperature?: number;
    repeatPenalty?: number;
    repeatLastN?: number;
    topK?: number;
    topP?: number;
    exampleMessages?: { text: string }[];
    canDeleteExampleMessages?: boolean;
    firstMessages?: { text: string }[];
    narrative?: string;
    promptTemplate?: 'general' | 'ChatML' | 'Llama3' | 'Gemma2' | 'CommandR' | 'MistralInstruct' | null;
    grammar?: string | null;
    messages?: (ByafAiMessage | ByafHumanMessage)[];
    backgroundImage?: string;
};

type ByafChatBackground = { name: string; data: Buffer; paths: string[] };
type ByafImage = { filename: string; image: Buffer; label: string };

const isoDate = z.union([z.iso.datetime({ offset: true, local: true }), z.iso.date()]);

function messageDate(value: unknown): string | number | null {
    if (typeof value === 'string') {
        if (!/^-?\d+$/.test(value)) {
            return isoDate.safeParse(value).success ? value : null;
        }
        value = Number(value);
    }
    return typeof value === 'number' && Number.isFinite(new Date(value).getTime()) ? value : null;
}

/**
 * A parser for BYAF (Backyard Archive Format) files.
 */
export class ByafParser {
    readonly #data: ArrayBufferLike;

    constructor(data: ArrayBufferLike) {
        this.#data = data;
    }

    /**
     * Replaces known macros in a string.
     */
    private static replaceMacros(str?: string): string {
        return String(str || '')
            .replace(/#{user}:/gi, '{{user}}:')
            .replace(/#{character}:/gi, '{{char}}:')
            .replace(/{character}(?!})/gi, '{{char}}')
            .replace(/{user}(?!})/gi, '{{user}}');
    }

    /**
     * Formats example messages for a character.
     */
    private static formatExampleMessages(examples?: ByafScenario['exampleMessages']): string {
        if (!Array.isArray(examples)) {
            return '';
        }

        let formattedExamples = '';

        examples.forEach((example) => {
            if (!example?.text) {
                return;
            }
            formattedExamples += `<START>\n${ByafParser.replaceMacros(example.text)}\n`;
        });

        return formattedExamples.trimEnd();
    }

    /**
     * Formats alternate greetings for a character.
     */
    private formatAlternateGreetings(scenarios?: ByafScenario[]): string[] {
        if (!Array.isArray(scenarios)) {
            return [];
        }

        // Skip one because it goes into 'first_mes'
        if (scenarios.length <= 1) {
            return [];
        }
        const greetings = new Set<string>();
        const firstScenarioFirstMessage = scenarios?.[0]?.firstMessages?.[0]?.text;
        for (const scenario of scenarios
            .slice(1)
            .filter((s) => Array.isArray(s.firstMessages) && s.firstMessages.length > 0)) {
            // As per the BYAF spec, "firstMessages" array MUST contain AT MOST one message.
            // So we only consider the first one if it exists.
            const firstMessage = scenario?.firstMessages?.[0];
            if (firstMessage?.text && firstMessage.text !== firstScenarioFirstMessage) {
                greetings.add(ByafParser.replaceMacros(firstMessage.text));
            }
        }
        return Array.from(greetings);
    }

    /**
     * Converts character book items to a structured format.
     * @returns Converted character book or undefined if invalid
     */
    private convertCharacterBook(items: ByafCharacter['loreItems']): CharacterBook | undefined {
        if (!Array.isArray(items) || items.length === 0) {
            return undefined;
        }

        const book: CharacterBook = {
            entries: [],
            extensions: {},
        };

        items.forEach((item, index) => {
            if (!item) {
                return;
            }
            book.entries.push({
                keys: ByafParser.replaceMacros(item?.key)
                    .split(',')
                    .map((key) => key.trim())
                    .filter(Boolean),
                content: ByafParser.replaceMacros(item?.value),
                extensions: {},
                enabled: true,
                insertion_order: index,
            });
        });

        return book;
    }

    /**
     * Extracts a character object from BYAF buffer.
     */
    private async getCharacterFromManifest(
        manifest: ByafManifest,
    ): Promise<{ character: ByafCharacter; characterPath: string }> {
        const charactersArray = manifest?.characters;

        if (!Array.isArray(charactersArray)) {
            throw new Error('Invalid BYAF file: missing characters array');
        }

        if (charactersArray.length === 0) {
            throw new Error('Invalid BYAF file: characters array is empty');
        }

        if (charactersArray.length > 1) {
            console.warn(
                'Warning: BYAF manifest contains more than one character, only the first one will be imported',
            );
        }

        const characterPath = charactersArray[0];
        if (!characterPath) {
            throw new Error('Invalid BYAF file: missing character path');
        }

        const characterBuffer = await extractFileFromZipBuffer(this.#data, characterPath);
        if (!characterBuffer) {
            throw new Error('Invalid BYAF file: failed to extract character JSON');
        }

        try {
            const character = JSON.parse(characterBuffer.toString());
            return { character, characterPath };
        } catch (error) {
            console.error('Failed to parse character JSON from BYAF:', error);
            throw new Error('Invalid BYAF file: character is not a valid JSON', { cause: error });
        }
    }

    /**
     * Extracts all scenario objects from BYAF buffer.
     */
    private async getScenariosFromManifest(manifest: ByafManifest): Promise<ByafScenario[]> {
        const scenariosArray = manifest?.scenarios;

        if (!Array.isArray(scenariosArray) || scenariosArray.length === 0) {
            console.warn('Warning: BYAF manifest contains no scenarios');
            return [{}];
        }

        const scenarios: ByafScenario[] = [];

        for (const scenarioPath of scenariosArray) {
            const scenarioBuffer = await extractFileFromZipBuffer(this.#data, scenarioPath);
            if (!scenarioBuffer) {
                console.warn('Warning: failed to extract BYAF scenario JSON');
                continue;
            }
            try {
                scenarios.push(JSON.parse(scenarioBuffer.toString()));
            } catch (error) {
                console.warn('Warning: BYAF scenario is not a valid JSON', error);
            }
        }

        if (scenarios.length === 0) {
            console.warn('Warning: BYAF manifest contains no valid scenarios');
            return [{}];
        }

        return scenarios;
    }

    /**
     * Extracts all character icon images from BYAF buffer.
     */
    private async getCharacterImages(character: ByafCharacter, characterPath: string): Promise<ByafImage[]> {
        const defaultAvatarBuffer = await fsPromises.readFile(DEFAULT_AVATAR_PATH);
        const characterImages = character?.images;

        if (!Array.isArray(characterImages) || characterImages.length === 0) {
            console.warn('Warning: BYAF character has no images');
            return [{ filename: '', image: defaultAvatarBuffer, label: '' }];
        }

        const imageBuffers: ByafImage[] = [];
        for (const image of characterImages) {
            const imagePath = image?.path;
            if (!imagePath) {
                console.warn('Warning: BYAF character image path is empty');
                continue;
            }

            const fullImagePath = urlJoin(path.dirname(characterPath), imagePath);
            const imageBuffer = await extractFileFromZipBuffer(this.#data, fullImagePath);
            if (!imageBuffer) {
                console.warn('Warning: failed to extract BYAF character image');
                continue;
            }

            imageBuffers.push({ filename: path.basename(imagePath), image: imageBuffer, label: image?.label || '' });
        }
        if (imageBuffers.length === 0) {
            console.warn('Warning: BYAF character has no valid images');
            return [{ filename: '', image: defaultAvatarBuffer, label: '' }];
        }
        return imageBuffers;
    }

    /**
     * Formats BYAF data as a character card.
     */
    private getCharacterCard(
        manifest: ByafManifest,
        character: ByafCharacter,
        scenarios: ByafScenario[],
    ): TavernCardV2 & { create_date: string } {
        return {
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name: character?.name || character?.displayName || '',
                description: ByafParser.replaceMacros(character?.persona),
                personality: '',
                scenario: ByafParser.replaceMacros(scenarios[0]?.narrative),
                first_mes: ByafParser.replaceMacros(scenarios[0]?.firstMessages?.[0]?.text),
                mes_example: ByafParser.formatExampleMessages(scenarios[0]?.exampleMessages),
                creator_notes: manifest?.author?.backyardURL || '', // To preserve the link to the author from BYAF manifest, this is a good place.
                system_prompt: ByafParser.replaceMacros(scenarios[0]?.formattingInstructions),
                post_history_instructions: '',
                alternate_greetings: this.formatAlternateGreetings(scenarios),
                character_book: this.convertCharacterBook(character?.loreItems),
                tags: character?.isNSFW ? ['nsfw'] : [], // Since there are no tags in BYAF spec, we can use this to preserve the isNSFW flag.
                creator: manifest?.author?.name || '',
                character_version: '',
                extensions: { ...(character?.displayName && { display_name: character?.displayName }) }, // Preserve display name unmodified using extensions. "display_name" is not used by SillyTavern currently.
            },
            create_date: new Date().toISOString(),
        };
    }
    /**
     * Gets chat backgrounds from BYAF data mapped to their respective scenarios.
     */
    private async getChatBackgrounds(
        character: ByafCharacter,
        scenarios: ByafScenario[],
    ): Promise<Array<ByafChatBackground>> {
        const backgrounds: ByafChatBackground[] = [];
        let i = 1;
        for (const scenario of scenarios) {
            const bgImagePath = scenario?.backgroundImage;
            if (bgImagePath) {
                const data = await extractFileFromZipBuffer(this.#data, bgImagePath);
                if (data) {
                    const existingIndex = backgrounds.findIndex((bg) => bg.data.compare(data) === 0);
                    if (existingIndex !== -1) {
                        backgrounds[existingIndex].paths.push(bgImagePath);
                        continue; // Skip adding a new background since it already exists
                    }
                    backgrounds.push({
                        name: `${character?.name} bg ${i++}`,
                        data: data,
                        paths: [bgImagePath],
                    });
                }
            }
        }
        return backgrounds;
    }

    /**
     * Gets the manifest from the BYAF data.
     */
    private async getManifest(): Promise<ByafManifest> {
        const manifestBuffer = await extractFileFromZipBuffer(this.#data, 'manifest.json');
        if (!manifestBuffer) {
            throw new Error('Failed to extract manifest.json from BYAF file');
        }

        const manifest = JSON.parse(manifestBuffer.toString());
        if (!manifest || typeof manifest !== 'object') {
            throw new Error('Invalid BYAF manifest');
        }

        return manifest;
    }

    /** Imports a chat from BYAF format. */
    static getChatFromScenario(
        scenario: ByafScenario,
        userName: string | null | undefined,
        characterName: string,
        chatBackgrounds: Array<ByafChatBackground>,
    ): string {
        const chatBackground =
            chatBackgrounds.find((bg) => bg.paths.includes(scenario?.backgroundImage || ''))?.name || '';

        const chat: object[] = [
            {
                user_name: 'unused',
                character_name: 'unused',
                chat_metadata: {
                    scenario: scenario?.narrative ?? '',
                    mes_example: ByafParser.formatExampleMessages(scenario?.exampleMessages),
                    system_prompt: ByafParser.replaceMacros(scenario?.formattingInstructions),
                    mes_examples_optional: scenario?.canDeleteExampleMessages ?? false,
                    byaf_model_settings: {
                        model: scenario?.model ?? '',
                        temperature: scenario?.temperature ?? 1.2,
                        top_k: scenario?.topK ?? 40,
                        top_p: scenario?.topP ?? 0.9,
                        min_p: scenario?.minP ?? 0.1,
                        min_p_enabled: scenario?.minPEnabled ?? true,
                        repeat_penalty: scenario?.repeatPenalty ?? 1.05,
                        repeat_penalty_tokens: scenario?.repeatLastN ?? 256,
                        by_prompt_template: scenario?.promptTemplate ?? 'general',
                        grammar: scenario?.grammar ?? null,
                    },
                    chat_backgrounds: chatBackground ? [chatBackground] : [],
                    custom_background: chatBackground ? `url("${encodeURI(chatBackground)}")` : '',
                },
            },
        ];
        const messages = scenario?.messages;
        const userMessages = messages?.filter((msg) => msg.type === 'human');
        const characterMessages = messages?.filter((msg) => msg.type === 'ai');
        const datedMessage = messages?.find((msg) => 'createdAt' in msg);
        const greeting = scenario?.firstMessages?.[0]?.text;
        if (greeting) {
            // AI messages store their creation dates on the individual outputs.
            const chatStartDate = datedMessage
                ? datedMessage.createdAt
                : messages?.length === 0
                  ? new Date().toISOString()
                  : characterMessages?.[0]?.outputs[0]?.createdAt;
            chat.push({ name: characterName, is_user: false, send_date: messageDate(chatStartDate), mes: greeting });
        }

        function appendMessage(message: ByafHumanMessage | ByafAiMessage) {
            if (message.type === 'human') {
                chat.push({
                    name: userName,
                    is_user: true,
                    send_date: messageDate(message.createdAt),
                    mes: message.text,
                });
                return;
            }

            const newest = message.outputs.reduce((a, b) =>
                new Date(a.activeTimestamp) >= new Date(b.activeTimestamp) ? a : b,
            );
            const swipes = message.outputs.map((output) => output.text);
            chat.push({
                name: characterName,
                is_user: false,
                send_date: messageDate(newest.createdAt),
                mes: newest.text,
                swipes,
                swipe_id: swipes.indexOf(newest.text),
            });
        }

        // Some older Backyard AI chats group messages by speaker. Interleave them only when
        // both speakers have the same number of messages. Otherwise preserve the archive order.
        if (userMessages && characterMessages && userMessages.length === characterMessages.length) {
            for (let i = 0; i < userMessages.length; i++) {
                appendMessage(userMessages[i]);
                appendMessage(characterMessages[i]);
            }
        } else if (messages) {
            for (const message of messages) {
                appendMessage(message);
            }
        } else {
            console.warn('Warning: BYAF scenario contained no messages property.');
        }

        return chat.map((obj) => JSON.stringify(obj)).join('\n');
    }

    /** Parses the BYAF data. */
    async parse() {
        const manifest = await this.getManifest();
        const { character, characterPath } = await this.getCharacterFromManifest(manifest);
        const scenarios = await this.getScenariosFromManifest(manifest);
        const images = await this.getCharacterImages(character, characterPath);
        const card = this.getCharacterCard(manifest, character, scenarios);
        const chatBackgrounds = await this.getChatBackgrounds(character, scenarios);
        return { card, images, scenarios, chatBackgrounds, character };
    }
}
