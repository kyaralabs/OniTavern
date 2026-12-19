import {
    eventSource,
    event_types,
    getCurrentChatId,
    isStreamingEnabled,
    name2,
    saveSettingsDebounced,
    substituteParams,
} from '../../../script.js';
import { ModuleWorkerWrapper, extension_settings, getContext, renderExtensionTemplateAsync } from '../../extensions.js';
import { delay, escapeRegex, getBase64Async, getStringHash, onlyUnique, regexFromString } from '../../utils.js';
import { accountStorage } from '../../util/AccountStorage.js';
import { ElevenLabsTtsProvider } from './elevenlabs.js';
import { power_user } from '../../power-user.js';
import { OpenAITtsProvider } from './openai.js';
import { OpenAICompatibleTtsProvider } from './openai-compatible.js';
import { XTTSTtsProvider } from './xtts.js';
import { AllTalkTtsProvider } from './alltalk.js';
import { SlashCommandParser } from '../../slash-commands/SlashCommandParser.js';
import { SlashCommand } from '../../slash-commands/SlashCommand.js';
import {
    ARGUMENT_TYPE,
    SlashCommandArgument,
    SlashCommandNamedArgument,
} from '../../slash-commands/SlashCommandArgument.js';
import { debounce_timeout } from '../../constants.js';
import { SlashCommandEnumValue, enumTypes } from '../../slash-commands/SlashCommandEnumValue.js';
import { enumIcons } from '../../slash-commands/SlashCommandCommonEnumsProvider.js';
import { POPUP_TYPE, callGenericPopup } from '../../popup.js';
import { GoogleNativeTtsProvider } from './google-native.js';
import { ChatterboxTtsProvider } from './chatterbox.js';
import { applyLocale, t } from '/scripts/i18n.js';

const UPDATE_INTERVAL = 1000;
const wrapper = new ModuleWorkerWrapper(moduleWorker);

let voiceMap = {}; // {charName:voiceid, charName2:voiceid2}
let lastChatId = null;
let lastMessage = null;
let lastMessageHash = null;
let periodicMessageGenerationTimer = null;
let lastPositionOfParagraphEnd = -1;
let currentInitVoiceMapPromise = null;
let currentInitVoiceMapProvider = null;

const DEFAULT_VOICE_MARKER = '[Default Voice]';
const DISABLED_VOICE_MARKER = 'disabled';

export function getPreviewString(lang) {
    const previewStrings = {
        'en-US': 'The quick brown fox jumps over the lazy dog',
        'en-GB': 'Sphinx of black quartz, judge my vow',
        'fr-FR': 'Portez ce vieux whisky au juge blond qui fume',
        'de-DE': 'Victor jagt zwölf Boxkämpfer quer über den großen Sylter Deich',
        'it-IT': "Pranzo d'acqua fa volti sghembi",
        'es-ES': 'Quiere la boca exhausta vid, kiwi, piña y fugaz jamón',
        'es-MX': 'Fabio me exige, sin tapujos, que añada cerveza al whisky',
        'ru-RU': 'В чащах юга жил бы цитрус? Да, но фальшивый экземпляр!',
        'pt-BR': 'Vejo xá gritando que fez show sem playback.',
        'pt-PR': 'Todo pajé vulgar faz boquinha sexy com kiwi.',
        'uk-UA': "Фабрикуймо гідність, лящім їжею, ґав хапаймо, з'єднавці чаш!",
        'pl-PL': 'Pchnąć w tę łódź jeża lub ośm skrzyń fig',
        'cs-CZ': 'Příliš žluťoučký kůň úpěl ďábelské ódy',
        'sk-SK': 'Vyhŕňme si rukávy a vyprážajme čínske ryžové cestoviny',
        'hu-HU': 'Árvíztűrő tükörfúrógép',
        'tr-TR': 'Pijamalı hasta yağız şoföre çabucak güvendi',
        'nl-NL': 'De waard heeft een kalfje en een pinkje opgegeten',
        'sv-SE': 'Yxskaftbud, ge vårbygd, zinkqvarn',
        'da-DK': 'Quizdeltagerne spiste jordbær med fløde, mens cirkusklovnen Walther spillede på xylofon',
        'ja-JP':
            'いろはにほへと　ちりぬるを　わかよたれそ　つねならむ　うゐのおくやま　けふこえて　あさきゆめみし　ゑひもせす',
        'ko-KR': '가나다라마바사아자차카타파하',
        'zh-CN': '我能吞下玻璃而不伤身体',
        'ro-RO': 'Muzicologă în bej vând whisky și tequila, preț fix',
        'bg-BG': 'Щъркелите се разпръснаха по цялото небе',
        'el-GR': 'Ταχίστη αλώπηξ βαφής ψημένη γη, δρασκελίζει υπέρ νωθρού κυνός',
        'fi-FI': 'Voi veljet, miksi juuri teille myin nämä vehkeet?',
        'he-IL': 'הקצינים צעקו: "כל הכבוד לצבא הצבאות!"',
        'id-ID': 'Jangkrik itu memang enak, apalagi kalau digoreng',
        'ms-MY': 'Muzik penyanyi wanita itu menggambarkan kehidupan yang penuh dengan duka nestapa',
        'th-TH': 'เป็นไงบ้างครับ ผมชอบกินข้าวผัดกระเพราหมูกรอบ',
        'vi-VN': 'Cô bé quàng khăn đỏ đang ngồi trên bãi cỏ xanh',
        'ar-SA': 'أَبْجَدِيَّة عَرَبِيَّة',
        'hi-IN': 'श्वेता ने श्वेता के श्वेते हाथों में श्वेता का श्वेता चावल पकड़ा',
    };
    const fallbackPreview = 'Neque porro quisquam est qui dolorem ipsum quia dolor sit amet';

    return previewStrings[lang] ?? fallbackPreview;
}

const ttsProviders = {
    AllTalk: AllTalkTtsProvider,
    Chatterbox: ChatterboxTtsProvider,
    ElevenLabs: ElevenLabsTtsProvider,
    'Google Gemini TTS': GoogleNativeTtsProvider,
    OpenAI: OpenAITtsProvider,
    'OpenAI Compatible': OpenAICompatibleTtsProvider,
    XTTSv2: XTTSTtsProvider,
};
let ttsProvider;
let ttsProviderName;

/**
 * Tells the user that no provider is selected, for text to speech they asked for.
 * @returns {boolean} True if no provider is selected
 */
function warnIfNoProvider() {
    if (ttsProvider) {
        return false;
    }

    toastr.warning(t`No TTS provider selected. Choose one in the TTS settings.`);
    return true;
}

async function onNarrateOneMessage() {
    if (warnIfNoProvider()) {
        return;
    }

    audioElement.src = '/sounds/silence.mp3';
    const context = getContext();
    const id = $(this).closest('.mes').attr('mesid');
    const message = context.chat[id];

    if (!message) {
        return;
    }

    resetTtsPlayback();
    processAndQueueTtsMessage(message, Number(id), { manual: true });
    moduleWorker();
}

const segmentLabels = { dialogue: '("Quotes")', action: '(*Text inside asterisks*)', other: '(Other text)' };

function voiceKey(name, type) {
    return extension_settings.tts.multi_voice_enabled && name !== DEFAULT_VOICE_MARKER
        ? `${name} ${segmentLabels[type]}`
        : name;
}

function voiceKeys(name) {
    return extension_settings.tts.multi_voice_enabled && name !== DEFAULT_VOICE_MARKER && name !== 'SillyTavern System'
        ? Object.keys(segmentLabels).map((type) => voiceKey(name, type))
        : [name];
}

// /speak can name a character outside the current chat. Use the provider's full map
// even after the message has been split into queued segments.
function resolveVoice(name, voiceMapKey) {
    const voice =
        voiceMap[voiceMapKey] ??
        voiceMap[name] ??
        (getContext().characters.some((char) => char.name === name) ? DEFAULT_VOICE_MARKER : null);
    return voice === DEFAULT_VOICE_MARKER ? voiceMap[DEFAULT_VOICE_MARKER] : voice;
}

async function onNarrateText(args, text) {
    if (!text || warnIfNoProvider()) {
        return '';
    }

    const provider = ttsProvider;
    await initVoiceMap();
    if (provider !== ttsProvider || !extension_settings.tts.enabled) {
        return '';
    }

    const baseName = args?.voice || name2;
    const name = (baseName === 'SillyTavern System' ? DEFAULT_VOICE_MARKER : baseName) || DEFAULT_VOICE_MARKER;

    // Prepare the actual segments once so an unvoiced command cannot interrupt pending speech.
    const segments = paragraphs(text).flatMap((line) => prepareSegments(line, name, provider));
    if (!segments.length) {
        return '';
    }
    const voices = segments.map(({ type }) => resolveVoice(name, voiceKey(name, type)));
    if (!voices.some((voice) => voice && voice !== DISABLED_VOICE_MARKER)) {
        toastr.info(
            voices.includes(DISABLED_VOICE_MARKER)
                ? `TTS voice for ${name} is disabled.`
                : `Specified voice for ${name} was not found. Check the TTS extension settings.`,
        );
        return '';
    }

    resetTtsPlayback();
    for (const segment of segments) {
        ttsJobQueue.push({ name, mes: text, manual: true, segmentType: segment.type, segmentText: segment.text });
    }
    await moduleWorker();

    return '';
}

async function moduleWorker() {
    if (!extension_settings.tts.enabled) {
        return;
    }

    processTtsQueue();
    processAudioJobQueue();
    updateUiAudioPlayState();
}

function resetTtsPlayback() {
    // Clear currently processing jobs
    currentTtsJob = null;
    currentAudioJob = null;

    // Reset audio element
    audioElement.currentTime = 0;
    audioElement.src = '';

    // Clear any queue items
    ttsJobQueue.splice(0, ttsJobQueue.length);
    audioJobQueue.splice(0, audioJobQueue.length);

    // Set audio ready to process again
    audioQueueProcessorReady = true;
}

function isTtsProcessing() {
    let processing = false;

    // Check job queues
    if (ttsJobQueue.length > 0 || audioJobQueue.length > 0) {
        processing = true;
    }
    // Check current jobs
    if (currentTtsJob != null || currentAudioJob != null) {
        processing = true;
    }
    return processing;
}

/**
 * @typedef {ChatMessage & { id?: number, manual?: boolean, segmentText?: string, segmentType?: string }} TtsMessage
 */

/**
 * Clones a message, attaches the given message ID, then splits by paragraphs
 * (if enabled) and adds each part to the TTS job queue.
 * @param {ChatMessage} message - The message object to be processed.
 * @param {number|null} [messageId=null] - The chat message index to associate with TTS events.
 * @param {object} [options={}] - Additional options for processing.
 * @param {boolean} [options.manual=false] - Whether this TTS job was manually triggered (e.g., from the UI) rather than automatically from a new chat message.
 * @returns {void}
 */
function processAndQueueTtsMessage(message, messageId = null, { manual = false } = {}) {
    // Without a provider, nothing is spoken and nothing is sent anywhere.
    if (!ttsProvider) {
        return;
    }

    const clone = structuredClone(message);
    for (const mes of paragraphs(clone.mes)) {
        ttsJobQueue.push({ ...clone, mes, id: messageId, manual });
    }
}

function paragraphs(text) {
    return extension_settings.tts.narrate_by_paragraphs ? text.split('\n').filter(Boolean) : [text];
}

function debugTtsPlayback() {
    console.log(
        JSON.stringify({
            ttsProviderName: ttsProviderName,
            voiceMap: voiceMap,
            audioPaused: audioPaused,
            audioJobQueue: audioJobQueue,
            currentAudioJob: currentAudioJob,
            audioQueueProcessorReady: audioQueueProcessorReady,
            ttsJobQueue: ttsJobQueue,
            currentTtsJob: currentTtsJob,
            ttsConfig: extension_settings.tts,
        }),
    );
}
globalThis.debugTtsPlayback = debugTtsPlayback;

//##################//
//   Audio Control  //
//##################//

let audioElement = new Audio();
audioElement.id = 'tts_audio';
audioElement.autoplay = true;

/**
 * @type AudioJob[] Audio job queue
 * @typedef {{audioBlob: Blob | string}} AudioJob Audio job object
 */
const audioJobQueue = [];
/**
 * @type AudioJob Current audio job
 */
let currentAudioJob;
let audioPaused = false;
let audioQueueProcessorReady = true;

/**
 * Play audio data from audio job object.
 * @param {AudioJob} audioJob Audio job object
 * @returns {Promise<void>} Promise that resolves when audio playback is started
 */
async function playAudioData(audioJob) {
    const { audioBlob } = audioJob;
    // Since current audio job can be cancelled, don't playback if it is null
    if (currentAudioJob == null) {
        console.log('Cancelled TTS playback because currentAudioJob was null');
    }
    if (audioBlob instanceof Blob) {
        const src = await getBase64Async(audioBlob);
        if (currentAudioJob !== audioJob) {
            return;
        }
        audioElement.src = src;
    } else if (typeof audioBlob === 'string') {
        audioElement.src = audioBlob;
    } else {
        throw `TTS received invalid audio data type ${typeof audioBlob}`;
    }
    audioElement.addEventListener('ended', completeCurrentAudioJob);
    audioElement.addEventListener('canplay', () => {
        console.debug('Starting TTS playback');
        audioElement.playbackRate = extension_settings.tts.playback_rate;
        audioElement.play();
    });
}

globalThis.tts_preview = function (id) {
    const audio = document.getElementById(id);

    if (audio instanceof HTMLAudioElement && !$(audio).data('disabled')) {
        audio.play();
    } else {
        ttsProvider.previewTtsVoice?.(id);
    }
};

async function onTtsVoicesClick() {
    if (warnIfNoProvider()) {
        return;
    }

    let popupText = '';

    try {
        const voiceIds = await ttsProvider.fetchTtsVoiceObjects();

        for (const voice of voiceIds) {
            popupText += `
            <div class="voice_preview">
                <span class="voice_lang">${voice.lang || ''}</span>
                <b class="voice_name">${voice.name}</b>
                <i onclick="tts_preview('${voice.voice_id}')" class="fa-solid fa-play"></i>
            </div>`;
            if (voice.preview_url) {
                popupText += `<audio id="${voice.voice_id}" src="${voice.preview_url}" data-disabled="${voice.preview_url == false}"></audio>`;
            }
        }
    } catch {
        popupText = 'Could not load voices list. Check your API key.';
    }

    callGenericPopup(popupText, POPUP_TYPE.TEXT, '', { allowVerticalScrolling: true });
}

function updateUiAudioPlayState() {
    if (extension_settings.tts.enabled == true) {
        $('#ttsExtensionMenuItem').show();
        let img;
        // Give user feedback that TTS is active by setting the stop icon if processing or playing
        if (!audioElement.paused || isTtsProcessing()) {
            img = 'fa-solid fa-stop-circle extensionsMenuExtensionButton';
        } else {
            img = 'fa-solid fa-circle-play extensionsMenuExtensionButton';
        }
        $('#tts_media_control').attr('class', img);
    } else {
        $('#ttsExtensionMenuItem').hide();
    }
}

function onAudioControlClicked() {
    audioElement.src = '/sounds/silence.mp3';
    let context = getContext();
    // Not pausing, doing a full stop to anything TTS is doing. Better UX as pause is not as useful
    if (!audioElement.paused || isTtsProcessing()) {
        resetTtsPlayback();
    } else if (context?.chat?.length > 0) {
        // Default play behavior if not processing or playing is to play the last message.
        const id = context.chat.length - 1;
        processAndQueueTtsMessage(context.chat[id], id, { manual: true });
    }
    updateUiAudioPlayState();
}

function addAudioControl() {
    $('#tts_wand_container').append(
        applyLocale(`
        <div id="ttsExtensionMenuItem" class="list-group-item flex-container flexGap5">
            <div id="tts_media_control" class="extensionsMenuExtensionButton "/></div>
            <span data-i18n="TTS Playback">TTS Playback</span>
        </div>`),
    );
    $('#tts_wand_container').append(
        applyLocale(`
        <div id="ttsExtensionNarrateAll" class="list-group-item flex-container flexGap5">
            <div class="extensionsMenuExtensionButton fa-solid fa-radio"></div>
            <span data-i18n="Narrate All Chat">Narrate All Chat</span>
        </div>`),
    );
    $('#ttsExtensionMenuItem')
        .attr('title', t`TTS play/pause`)
        .attr('data-i18n', '[title]TTS play/pause')
        .on('click', onAudioControlClicked);
    $('#ttsExtensionNarrateAll')
        .attr('title', t`Narrate all messages in the current chat. Includes user messages, excludes hidden comments.`)
        .attr(
            'data-i18n',
            '[title]Narrate all messages in the current chat. Includes user messages, excludes hidden comments.',
        )
        .on('click', playFullConversation);
    updateUiAudioPlayState();
}

function completeCurrentAudioJob() {
    audioQueueProcessorReady = true;
    currentAudioJob = null;
    // updateUiPlayState();
    wrapper.update();
}

async function processAudioJobQueue() {
    // Nothing to do, audio not completed, or audio paused - stop processing.
    if (audioJobQueue.length == 0 || !audioQueueProcessorReady || audioPaused) {
        return;
    }
    try {
        audioQueueProcessorReady = false;
        currentAudioJob = audioJobQueue.shift();
        playAudioData(currentAudioJob);
    } catch (error) {
        toastr.error(error.toString());
        console.error(error);
        audioQueueProcessorReady = true;
    }
}

//################//
//  TTS Control   //
//################//

/** @type {TtsMessage[]} */
const ttsJobQueue = [];
/** @type {TtsMessage|null} */
let currentTtsJob = null; // Null if nothing is currently being processed

function completeTtsJob() {
    console.info(`Current TTS job for ${currentTtsJob?.name} completed.`);
    currentTtsJob = null;
}

/**
 * Generates speech for the current job and queues its audio.
 * @param {string} text Text to speak
 * @param {string} voiceId Voice ID
 * @param {string} char Character name
 * @param {string|null} voiceMapKey Voice map key, with segment qualifiers
 * @param {() => boolean} isCurrent Whether the job is still current. Playback can be reset (another provider, a
 * swipe, a new chat) while it waits: then its audio is dropped.
 */
async function tts(text, voiceId, char, voiceMapKey, isCurrent) {
    const messageId = currentTtsJob?.id ?? null;

    await eventSource.emit(event_types.TTS_JOB_STARTED, { messageId, characterName: char, text, voiceId });
    if (!isCurrent()) {
        return;
    }

    const response = await ttsProvider.generateTts(text, voiceId, voiceMapKey);
    if (!isCurrent()) {
        return;
    }
    // AllTalk and XTTSv2 can return a streaming URL instead of an audio response.
    const audio = typeof response === 'string' ? response : await response.blob();
    if (!isCurrent()) {
        return;
    }
    const mimeType = typeof audio === 'string' ? '' : audio.type;
    if (typeof audio !== 'string' && !mimeType.startsWith('audio/')) {
        throw new Error(`TTS received HTTP response with invalid data format. Expecting audio/*, got ${mimeType}`);
    }
    audioJobQueue.push({ audioBlob: audio });
    await eventSource.emit(event_types.TTS_AUDIO_READY, {
        messageId,
        characterName: char,
        text,
        audio,
        mimeType,
    });
    if (!isCurrent()) {
        return;
    }
    await eventSource.emit(event_types.TTS_JOB_COMPLETE, { messageId, characterName: char });
    if (isCurrent()) {
        completeTtsJob();
    }
}

function parseMessageSegments(text) {
    if (!extension_settings.tts.multi_voice_enabled) {
        return [{ type: 'other', text: text }];
    }

    const segments = [];
    const segmentRegex =
        /(\*[^*]*?\*)|(".*?")|(\u201C.*?\u201D)|(\u00AB.*?\u00BB)|(\u300C.*?\u300D)|(\u300E.*?\u300F)|(\uFF02.*?\uFF02)/gim;
    let lastIndex = 0;
    let match;

    segmentRegex.lastIndex = 0;

    while ((match = segmentRegex.exec(text)) !== null) {
        // Add other text before this match
        if (match.index > lastIndex) {
            const otherText = text.substring(lastIndex, match.index).trim();
            if (otherText && otherText.length > 0) {
                segments.push({ type: 'other', text: otherText });
            }
        }

        const matchedText = match[0];
        let segmentType = 'other';
        let content = '';

        if (match[1]) {
            // Asterisk content (*action*)
            segmentType = 'action';
            content = matchedText.slice(1, -1);
        } else if (match[2] || match[3] || match[4] || match[5] || match[6] || match[7]) {
            // Various quote types ("dialogue")
            segmentType = 'dialogue';
            content = matchedText.slice(1, -1);
        }

        // Trim and check for actual content
        content = content.trim();
        if (content.length > 0) {
            segments.push({
                type: segmentType,
                text: content,
            });
        }

        lastIndex = match.index + matchedText.length;
    }

    // Add remaining other text after last match
    if (lastIndex < text.length) {
        const otherText = text.substring(lastIndex).trim();
        if (otherText.length > 0) {
            segments.push({ type: 'other', text: otherText });
        }
    }

    // If no segments found and not empty, treat whole text as other text
    if (segments.length === 0 && text.trim().length > 0) {
        segments.push({ type: 'other', text: text.trim() });
    }

    return segments;
}

async function processTtsQueue() {
    // Called each moduleWorker iteration to pull chat messages from queue
    if (currentTtsJob || ttsJobQueue.length <= 0 || audioPaused) {
        return;
    }

    console.debug('New message found, running TTS');
    currentTtsJob = ttsJobQueue.shift();
    // Playback can be reset, or the provider changed, while this job waits: then it stops and leaves the new state alone.
    const job = currentTtsJob;
    const provider = ttsProvider;
    const isCurrent = () => currentTtsJob === job && ttsProvider === provider;

    // Handle segmented jobs that already have processed text
    if (currentTtsJob.segmentType && currentTtsJob.segmentText) {
        const char = currentTtsJob.name;
        const segmentText = currentTtsJob.segmentText;
        const segmentType = currentTtsJob.segmentType;

        console.log(`TTS (${segmentType}): ${segmentText}`);

        try {
            const voiceMapKey = voiceKey(char, segmentType);
            const voiceMapEntry = resolveVoice(char, voiceMapKey);

            if (voiceMapEntry === DISABLED_VOICE_MARKER) {
                const storageKey = `tts_disabled_warned_${char}`;
                if (!accountStorage.getItem(storageKey) || currentTtsJob.manual) {
                    accountStorage.setItem(storageKey, 'true');
                    toastr.info(`TTS voice for ${char} is disabled.`);
                }
                currentTtsJob = null;
                setTimeout(() => wrapper.update(), 0);
                return;
            }

            if (!voiceMapEntry) {
                throw `${char} not in voicemap. Configure character in extension settings voice map`;
            }

            const voice = await provider.getVoice(voiceMapEntry);
            if (!isCurrent()) {
                return;
            }
            const voiceId = voice.voice_id;
            if (voiceId == null) {
                toastr.error(`Specified voice for ${char} was not found. Check the TTS extension settings.`);
                throw `Unable to attain voiceId for ${char}`;
            }

            // Pass the full voiceMapKey (e.g., "User ("Quotes")") as well with character name
            await tts(segmentText, voiceId, char, voiceMapKey, isCurrent);
        } catch (error) {
            if (!isCurrent()) {
                return;
            }
            toastr.error(error.toString());
            console.error(error);
            currentTtsJob = null;
        }
        return;
    }

    try {
        const segments = prepareSegments(job.mes, job.name, provider);
        for (const segment of segments.reverse()) {
            ttsJobQueue.unshift({ ...job, segmentType: segment.type, segmentText: segment.text });
        }
    } catch (error) {
        toastr.error(error.toString());
        console.error(error);
    } finally {
        completeTtsJob();
    }
}

function prepareSegments(text, char, provider) {
    // Substitute macros
    text = substituteParams(text);

    if (extension_settings.tts.skip_codeblocks) {
        text = text.replace(/```.*?```/gs, '').trim();
        text = text.replace(/~~~.*?~~~/gs, '').trim();
    }

    if (extension_settings.tts.skip_tags) {
        text = text.replace(/<.*?>[\s\S]*?<\/.*?>/g, '').trim();
    }

    if (!extension_settings.tts.pass_asterisks) {
        text = extension_settings.tts.narrate_dialogues_only
            ? text.replace(/\*[^*]*?(\*|$)/g, '').trim() // remove asterisks content
            : text.replaceAll('*', '').trim(); // remove just the asterisks
    }

    if (extension_settings.tts.apply_regex && extension_settings.tts.regex_pattern) {
        const regex = regexFromString(extension_settings.tts.regex_pattern);
        if (regex) {
            // Clean up extra spaces that might be left after removal
            text = text.replace(regex, '').replace(/\s+/g, ' ').trim();
        } else {
            console.warn('Invalid regex pattern:', extension_settings.tts.regex_pattern);
        }
    }

    if (extension_settings.tts.narrate_quoted_only) {
        text = joinQuotedBlocks(text, { separator: provider.separator, includeQuotes: true });
    }

    // Remove embedded images
    text = text.replace(/!\[.*?]\([^)]*\)/g, '');

    if (provider.processText) {
        text = provider.processText(text);
    }

    // Collapse newlines and spaces into single space
    text = text.replace(/\s+/g, ' ').trim();

    console.log(`TTS: ${text}`);

    // Remove character name from start of the line if power user setting is disabled
    if (char && !power_user.allow_name2_display) {
        const escapedChar = escapeRegex(char);
        text = text.replace(new RegExp(`^${escapedChar}:`, 'gm'), '');
    }

    return text ? parseMessageSegments(text) : [];
}

/**
 * Extract and join quoted blocks with proper matching pairs and nesting.
 * - Captures outermost quotes and everything inside (including different inner quote styles).
 * - Requires matching opener/closer style (e.g., “ ... ”, 「 ... 」, « ... », etc.).
 * - Ignores incomplete/unclosed quotes (doesn't include them in the result).
 * - Symmetric quotes like "..." and ＂...＂ are supported (not nesting the same symmetric style).
 *
 * @param {string} text - The text to process
 * @param {object} [opts={}] - Optional options object
 * @param {string} [opts.separator=' ... '] - String to join multiple quoted blocks
 * @param {boolean} [opts.includeQuotes=true] - Keep the quote chars around the captured text
 * @param {boolean} [opts.returnEmptyOnNoQuotes=false] - Return an empty string if no quotes are found
 * @param {Array<[string,string]>} [opts.pairs] - Custom quote pairs; defaults cover EN/DE/FR/JP
 * @returns {string} The joined quoted blocks, or the original text if no quotes found
 */
function joinQuotedBlocks(text, opts = {}) {
    const {
        separator = ' ... ',
        includeQuotes = true,
        returnEmptyOnNoQuotes = false,
        pairs = [
            // typographic doubles
            ['„', '“'], // DE low-high
            ['“', '”'], // EN
            ['«', '»'], // FR open « close »
            ['»', '«'], // Some locales open »
            // typographic singles
            ['‘', '’'],
            ['‚', '‘'],
            // Japanese corner quotes
            ['「', '」'],
            ['『', '』'],
            // symmetric doubles
            ['"', '"'],
            ['＂', '＂'],
        ],
    } = opts;

    if (!text || typeof text !== 'string') return text;

    const openToClose = Object.fromEntries(pairs);

    const segments = [];
    const stack = []; // [{ opener, expectedClose, start }]
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const top = stack[stack.length - 1];

        // Prefer closing the current open pair if the char matches its expected closer
        if (top && ch === top.expectedClose) {
            const finished = stack.pop();
            if (stack.length === 0) {
                // Only collect outermost quotes (contains all nested content)
                segments.push(text.slice(finished.start, i + 1));
            }
            continue;
        }

        // Otherwise, see if this is a new opener
        if (openToClose[ch]) {
            stack.push({ opener: ch, expectedClose: openToClose[ch], start: i });
            continue;
        }

        // If it's a stray closer that doesn't match current top, ignore
    }

    if (!segments.length) return returnEmptyOnNoQuotes ? '' : text;

    const cleaned = includeQuotes ? segments : segments.map((s) => s.slice(1, -1)); // all defined pairs are single-char quotes

    return cleaned.join(separator);
}

async function playFullConversation() {
    if (warnIfNoProvider()) {
        return;
    }

    resetTtsPlayback();

    if (!extension_settings.tts.enabled) {
        return toastr.warning('TTS is disabled. Please enable it in the extension settings.');
    }

    const context = getContext();

    context.chat.forEach((msg, i) => {
        if (!msg.is_system && msg.mes !== '...' && msg.mes !== '') {
            processAndQueueTtsMessage(msg, i, { manual: false });
        }
    });

    if (ttsJobQueue.length === 0) {
        return toastr.info('No messages to narrate.');
    }
}

globalThis.playFullConversation = playFullConversation;

//#############################//
//  Extension UI and Settings  //
//#############################//

function loadSettings() {
    for (const key in defaultSettings) {
        if (!(key in extension_settings.tts)) {
            extension_settings.tts[key] = defaultSettings[key];
        }
    }
    $('#tts_provider').val(extension_settings.tts.currentProvider);
    $('#tts_enabled').prop('checked', extension_settings.tts.enabled);
    $('#tts_narrate_dialogues').prop('checked', extension_settings.tts.narrate_dialogues_only);
    $('#tts_narrate_quoted').prop('checked', extension_settings.tts.narrate_quoted_only);
    $('#tts_auto_generation').prop('checked', extension_settings.tts.auto_generation);
    $('#tts_periodic_auto_generation').prop('checked', extension_settings.tts.periodic_auto_generation);
    $('#tts_narrate_by_paragraphs').prop('checked', extension_settings.tts.narrate_by_paragraphs);
    $('#tts_narrate_user').prop('checked', extension_settings.tts.narrate_user);
    $('#tts_pass_asterisks').prop('checked', extension_settings.tts.pass_asterisks);
    $('#tts_skip_codeblocks').prop('checked', extension_settings.tts.skip_codeblocks);
    $('#tts_skip_tags').prop('checked', extension_settings.tts.skip_tags);
    $('#tts_multi_voice_enabled').prop('checked', extension_settings.tts.multi_voice_enabled);
    $('#tts_apply_regex').prop('checked', extension_settings.tts.apply_regex);
    $('#tts_regex_pattern').val(extension_settings.tts.regex_pattern);
    $('#tts_regex_block').toggle(extension_settings.tts.apply_regex);
    updateRegexPatternWarning();
    $('#playback_rate').val(extension_settings.tts.playback_rate);
    $('#playback_rate_counter').val(Number(extension_settings.tts.playback_rate).toFixed(2));

    $('body').toggleClass('tts', extension_settings.tts.enabled);
}

const defaultSettings = {
    voiceMap: '',
    ttsEnabled: false,
    currentProvider: '',
    auto_generation: true,
    narrate_user: false,
    playback_rate: 1,
    multi_voice_enabled: false,
    apply_regex: false,
    regex_pattern: '',
};

function setTtsStatus(status, success) {
    $('#tts_status').text(status);
    if (success) {
        $('#tts_status').removeAttr('style');
    } else {
        $('#tts_status').css('color', 'red');
    }
}

async function onRefreshClick() {
    if (warnIfNoProvider()) {
        return;
    }

    const provider = ttsProvider;
    try {
        await provider.onRefreshClick?.();
        if (provider !== ttsProvider) {
            return;
        }
        saveTtsProviderSettings();
        setTtsStatus('Successfully applied settings', true);
        await initVoiceMap();
    } catch (error) {
        if (provider === ttsProvider) {
            toastr.error(error.toString());
            console.error(error);
            setTtsStatus(error, false);
        }
    }
}

function onEnableClick() {
    extension_settings.tts.enabled = $('#tts_enabled').is(':checked');
    updateUiAudioPlayState();
    saveSettingsDebounced();
    $('body').toggleClass('tts', extension_settings.tts.enabled);
}

function onAutoGenerationClick() {
    extension_settings.tts.auto_generation = !!$('#tts_auto_generation').prop('checked');
    saveSettingsDebounced();
}

function onPeriodicAutoGenerationClick() {
    extension_settings.tts.periodic_auto_generation = !!$('#tts_periodic_auto_generation').prop('checked');
    saveSettingsDebounced();
}

function onNarrateByParagraphsClick() {
    extension_settings.tts.narrate_by_paragraphs = !!$('#tts_narrate_by_paragraphs').prop('checked');
    saveSettingsDebounced();
}

function onNarrateDialoguesClick() {
    extension_settings.tts.narrate_dialogues_only = !!$('#tts_narrate_dialogues').prop('checked');
    saveSettingsDebounced();
}

function onNarrateUserClick() {
    extension_settings.tts.narrate_user = !!$('#tts_narrate_user').prop('checked');
    saveSettingsDebounced();
}

function onNarrateQuotedClick() {
    extension_settings.tts.narrate_quoted_only = !!$('#tts_narrate_quoted').prop('checked');
    saveSettingsDebounced();
}

function onSkipCodeblocksClick() {
    extension_settings.tts.skip_codeblocks = !!$('#tts_skip_codeblocks').prop('checked');
    saveSettingsDebounced();
}

function onSkipTagsClick() {
    extension_settings.tts.skip_tags = !!$('#tts_skip_tags').prop('checked');
    saveSettingsDebounced();
}

function onPassAsterisksClick() {
    extension_settings.tts.pass_asterisks = !!$('#tts_pass_asterisks').prop('checked');
    saveSettingsDebounced();
    console.log('setting pass asterisks', extension_settings.tts.pass_asterisks);
}

function onMultiVoiceClick() {
    extension_settings.tts.multi_voice_enabled = !!$('#tts_multi_voice_enabled').prop('checked');
    saveSettingsDebounced();
    // Reinitialize voice map to show/hide voices
    initVoiceMap();
}

function onApplyRegexChange() {
    extension_settings.tts.apply_regex = !!$('#tts_apply_regex').prop('checked');
    saveSettingsDebounced();
    $('#tts_regex_block').toggle(extension_settings.tts.apply_regex);
    updateRegexPatternWarning();
}

function onRegexPatternChange() {
    extension_settings.tts.regex_pattern = $('#tts_regex_pattern').val().toString();
    saveSettingsDebounced();
    updateRegexPatternWarning();
}

function updateRegexPatternWarning() {
    const warning = $('#tts_regex_warning');
    if (!extension_settings.tts.apply_regex) {
        warning.hide();
        return;
    }

    const pattern = extension_settings.tts.regex_pattern;
    if (!pattern) {
        warning.hide();
        return;
    }

    const regex = regexFromString(pattern);
    warning.toggle(!regex);
}

//##############//
// TTS Provider //
//##############//

async function loadTtsProvider(provider) {
    //Clear the current config and add new config
    $('#tts_provider_settings').html('');

    // Queued lines and the voice map belong to the provider being replaced: none of them goes to the new one.
    resetTtsPlayback();
    $('#tts_voicemap_block').empty();
    voiceMap = {};

    if (!provider) {
        extension_settings.tts.currentProvider = '';
        ttsProvider = null;
        ttsProviderName = '';
        setTtsStatus('', true);
        return;
    }

    if (!Object.hasOwn(ttsProviders, provider)) {
        console.warn(`Unknown TTS provider ${provider}`);
        return;
    }

    // Init provider references
    extension_settings.tts.currentProvider = provider;
    ttsProviderName = provider;
    ttsProvider = new ttsProviders[provider]();
    const loadingProvider = ttsProvider;
    setTtsStatus('', true);

    // Init provider settings
    $('#tts_provider_settings').append(ttsProvider.settingsHtml);
    const settings = (extension_settings.tts[provider] ??= {});
    const saved = settings.voiceMap;
    voiceMap = typeof saved === 'string' ? parseVoiceMap(saved) : (saved ?? {});
    try {
        await loadingProvider.loadSettings(settings);
        if (ttsProvider === loadingProvider) {
            await initVoiceMap();
        }
    } catch (error) {
        console.error(`TTS provider ${provider} failed to load`, error);
        // Ignore failures of a provider the user has already switched away from
        if (ttsProvider === loadingProvider) {
            setTtsStatus(String(error?.message ?? error), false);
        }
    }
}

function onTtsProviderChange() {
    ttsProvider?.dispose?.();
    loadTtsProvider($('#tts_provider').val());
    saveSettingsDebounced();
}

// Ensure that TTS provider settings are saved to extension settings.
export function saveTtsProviderSettings() {
    ttsProvider.settings.voiceMap = voiceMap;
    extension_settings.tts[ttsProviderName] = ttsProvider.settings;
    saveSettingsDebounced();
    console.info(`Saved settings ${ttsProviderName} ${JSON.stringify(ttsProvider.settings)}`);
}

//###################//
// voiceMap Handling //
//###################//

async function onChatChanged() {
    await onGenerationEnded();
    resetTtsPlayback();
    const voiceMapInit = initVoiceMap();
    await Promise.race([voiceMapInit, delay(debounce_timeout.relaxed)]);
    lastMessage = null;
}

async function onMessageEvent(messageId, lastCharIndex) {
    // If TTS is disabled, do nothing
    if (!extension_settings.tts.enabled) {
        return;
    }

    // Auto generation is disabled
    if (!extension_settings.tts.auto_generation) {
        return;
    }

    const context = getContext();

    // no characters or group selected
    if (!context.groupId && context.characterId === undefined) {
        return;
    }

    // Chat changed
    if (context.chatId !== lastChatId) {
        lastChatId = context.chatId;
        lastMessageHash = getStringHash(context.chat[messageId]?.mes ?? '');

        // Force to speak on the first message in the new chat
        if (context.chat.length === 1) {
            lastMessageHash = -1;
        }
    }

    // clone message object, as things go haywire if message object is altered below (it's passed by reference)
    /** @type {TtsMessage} */
    const message = structuredClone(context.chat[messageId]);
    const hashNew = getStringHash(message?.mes ?? '');

    // Ignore prompt-hidden messages
    if (message.is_system) {
        return;
    }

    // if no new messages, or same message, or same message hash, do nothing
    if (hashNew === lastMessageHash) {
        return;
    }

    // if we only want to process part of the message
    if (lastCharIndex) {
        message.mes = message.mes.substring(0, lastCharIndex);
    }

    const isLastMessageInCurrent = () =>
        lastMessage &&
        typeof lastMessage === 'object' &&
        message.swipe_id === lastMessage.swipe_id &&
        message.name === lastMessage.name &&
        message.is_user === lastMessage.is_user &&
        message.mes.indexOf(lastMessage.mes) !== -1;

    // if last message within current message, message got extended. only send diff to TTS.
    if (isLastMessageInCurrent()) {
        const tmp = structuredClone(message);
        message.mes = message.mes.replace(lastMessage.mes, '');
        lastMessage = tmp;
    } else {
        lastMessage = structuredClone(message);
    }

    // We're currently swiping. Don't generate voice
    if (!message || message.mes === '...' || message.mes === '') {
        return;
    }

    // Don't generate if message is a user message and user message narration is disabled
    if (message.is_user && !extension_settings.tts.narrate_user) {
        return;
    }

    // New messages, add new chat to history
    lastMessageHash = hashNew;
    lastChatId = context.chatId;

    // Without a provider, nothing is spoken. The message still counts as seen, so that a provider chosen later does
    // not read it.
    if (!ttsProvider) {
        return;
    }

    console.debug(`Adding message from ${message.name} for TTS processing: "${message.mes}"`);

    if (extension_settings.tts.periodic_auto_generation && isStreamingEnabled()) {
        message.id = messageId;
        ttsJobQueue.push(message);
    } else {
        processAndQueueTtsMessage(message, messageId, { manual: false });
    }
}

async function onMessageDeleted() {
    const context = getContext();

    // update internal references to new last message
    lastChatId = context.chatId;

    // compare against lastMessageHash. If it's the same, we did not delete the last chat item, so no need to reset tts queue
    const messageHash = getStringHash((context.chat.length && context.chat[context.chat.length - 1].mes) ?? '');
    if (messageHash === lastMessageHash) {
        return;
    }
    lastMessageHash = messageHash;
    lastMessage = context.chat.length ? structuredClone(context.chat[context.chat.length - 1]) : null;

    // stop any tts playback since message might not exist anymore
    resetTtsPlayback();
}

async function onGenerationStarted(generationType, _args, isDryRun) {
    // If dry running or quiet mode, do nothing
    if (isDryRun || ['quiet', 'impersonate'].includes(generationType)) {
        return;
    }

    // If TTS is disabled, do nothing
    if (!extension_settings.tts.enabled) {
        return;
    }

    // Auto generation is disabled
    if (!extension_settings.tts.auto_generation) {
        return;
    }

    // Periodic auto generation is disabled
    if (!extension_settings.tts.periodic_auto_generation) {
        return;
    }

    // If the reply is not being streamed
    if (!isStreamingEnabled()) {
        return;
    }

    // start the timer
    if (!periodicMessageGenerationTimer) {
        periodicMessageGenerationTimer = setInterval(onPeriodicMessageGenerationTick, UPDATE_INTERVAL);
    }
}

async function onGenerationEnded() {
    if (periodicMessageGenerationTimer) {
        clearInterval(periodicMessageGenerationTimer);
        periodicMessageGenerationTimer = null;
    }
    lastPositionOfParagraphEnd = -1;
}

async function onPeriodicMessageGenerationTick() {
    const context = getContext();

    // no characters or group selected
    if (!context.groupId && context.characterId === undefined) {
        return;
    }

    const lastMessageId = context.chat.length - 1;

    // the last message was from the user
    if (context.chat[lastMessageId].is_user) {
        return;
    }

    const lastMessage = structuredClone(context.chat[lastMessageId]);
    const lastMessageText = lastMessage?.mes ?? '';

    // look for double ending lines which should indicate the end of a paragraph
    let newLastPositionOfParagraphEnd = lastMessageText.indexOf('\n\n', lastPositionOfParagraphEnd + 1);
    // if not found, look for a single ending line which should indicate the end of a paragraph
    if (newLastPositionOfParagraphEnd === -1) {
        newLastPositionOfParagraphEnd = lastMessageText.indexOf('\n', lastPositionOfParagraphEnd + 1);
    }

    // send the message to the tts module if we found the new end of a paragraph
    if (newLastPositionOfParagraphEnd > -1) {
        onMessageEvent(lastMessageId, newLastPositionOfParagraphEnd);

        if (periodicMessageGenerationTimer) {
            lastPositionOfParagraphEnd = newLastPositionOfParagraphEnd;
        }
    }
}

/**
 * Get characters in current chat
 * @returns {string[]} - Array of character names
 */
function getCharacters() {
    const context = getContext();

    let characters = [];
    if (context.groupId === null) {
        // Single char chat
        characters.push(DEFAULT_VOICE_MARKER);
        characters.push(context.name1);
        characters.push(context.name2);
    } else {
        // Group chat
        characters.push(DEFAULT_VOICE_MARKER);
        characters.push(context.name1);
        const group = context.groups.find((group) => context.groupId == group.id);
        for (let member of group.members) {
            const character = context.characters.find((char) => char.avatar == member);
            if (character) {
                characters.push(character.name);
            }
        }
    }
    return characters.filter(onlyUnique).flatMap(voiceKeys);
}

export function sanitizeId(input) {
    // Remove any non-alphanumeric characters except underscore (_) and hyphen (-)
    let sanitized = encodeURIComponent(input).replace(/[^a-zA-Z0-9-_]/g, '');

    // Ensure first character is always a letter
    if (!/^[a-zA-Z]/.test(sanitized)) {
        sanitized = 'element_' + sanitized;
    }

    return sanitized;
}

function parseVoiceMap(voiceMapString) {
    let parsedVoiceMap = {};
    for (const [charName, voiceId] of voiceMapString.split(',').map((s) => s.split(':'))) {
        if (charName && voiceId) {
            parsedVoiceMap[charName.trim()] = voiceId.trim();
        }
    }
    return parsedVoiceMap;
}

function addVoiceSelector(name, voiceIds) {
    const sanitizedName = sanitizeId(name);
    const row = $('<div class="tts_voicemap_block_char flex-container flexGap5">').appendTo('#tts_voicemap_block');
    $('<span>').attr('id', `tts_voicemap_char_${sanitizedName}`).text(name).appendTo(row);
    const select = $('<select>').attr('id', `tts_voicemap_char_${sanitizedName}_voice`).appendTo(row);
    if (name !== DEFAULT_VOICE_MARKER) {
        select.append(new Option(DEFAULT_VOICE_MARKER, DEFAULT_VOICE_MARKER));
    }
    select.append(new Option(DISABLED_VOICE_MARKER, DISABLED_VOICE_MARKER));
    for (const voice of voiceIds) {
        select.append(new Option(voice.name, voice.name));
    }
    select.val(voiceMap[name]).on('change', () => {
        voiceMap[name] = select.val();
        saveSettingsDebounced();
    });
}

/**
 * Initialize the voice selectors for this chat.
 * If an initialization for the same provider is already in progress, it returns the existing Promise instead of
 * starting a new one. Another provider's does not wait for it: that one drops its results when it ends.
 * @returns {Promise} A promise that resolves when the initialization is complete.
 */
async function initVoiceMap() {
    // Preventing parallel execution
    if (currentInitVoiceMapPromise && currentInitVoiceMapProvider === ttsProvider) {
        return currentInitVoiceMapPromise;
    }

    const promise = (async () => {
        const initialChatId = getCurrentChatId();
        try {
            await initVoiceMapInternal();
        } finally {
            if (currentInitVoiceMapPromise === promise) {
                currentInitVoiceMapPromise = null;
            }
        }
        const currentChatId = getCurrentChatId();

        if (initialChatId !== currentChatId) {
            // Chat changed during initialization, reinitialize
            await initVoiceMap();
        }
    })();
    currentInitVoiceMapPromise = promise;
    currentInitVoiceMapProvider = ttsProvider;

    return promise;
}

/**
 * Initialize the voice selectors for this chat.
 */
async function initVoiceMapInternal() {
    // Gate initialization if not enabled or TTS Provider not ready. Prevents error popups.
    const enabled = $('#tts_enabled').is(':checked');
    if (!enabled || !ttsProvider) {
        return;
    }

    // The user can choose another provider while this waits: then drop the results.
    const provider = ttsProvider;

    $('#tts_voicemap_block').empty();
    let voices;
    try {
        await provider.checkReady();
        if (ttsProvider !== provider) {
            return;
        }
        voices = await provider.fetchTtsVoiceObjects();
    } catch (error) {
        if (ttsProvider === provider) {
            setTtsStatus(`TTS Provider not ready. ${error}`, false);
        }
        return;
    }
    if (ttsProvider !== provider) {
        return;
    }

    setTtsStatus('TTS Provider Loaded', true);
    for (const character of getCharacters()) {
        if (character === 'SillyTavern System') {
            continue;
        }
        voiceMap[character] ??= character === DEFAULT_VOICE_MARKER ? DISABLED_VOICE_MARKER : DEFAULT_VOICE_MARKER;
        addVoiceSelector(character, voices);
    }
    extension_settings.tts[ttsProviderName].voiceMap = voiceMap;
    saveSettingsDebounced();
}

/**
 * Deletes the browser storage of the removed Kokoro voice, which kept its model and voices in each browser that used
 * it. Runs at every start, in every browser, and never waits or fails. Remove after 2027-03-18.
 */
function deleteKokoroCaches() {
    if (!('caches' in globalThis)) {
        return;
    }

    for (const name of ['transformers-cache', 'kokoro-voices']) {
        caches.delete(name).catch((error) => console.debug(`Could not delete the ${name} cache`, error));
    }
}

export async function init() {
    deleteKokoroCaches();

    async function addExtensionControls() {
        const settingsHtml = $(await renderExtensionTemplateAsync('tts', 'settings'));
        $('#tts_container').append(settingsHtml);
        $('#tts_refresh').on('click', onRefreshClick);
        $('#tts_enabled').on('click', onEnableClick);
        $('#tts_narrate_dialogues').on('click', onNarrateDialoguesClick);
        $('#tts_narrate_quoted').on('click', onNarrateQuotedClick);
        $('#tts_skip_codeblocks').on('click', onSkipCodeblocksClick);
        $('#tts_skip_tags').on('click', onSkipTagsClick);
        $('#tts_pass_asterisks').on('click', onPassAsterisksClick);
        $('#tts_auto_generation').on('click', onAutoGenerationClick);
        $('#tts_periodic_auto_generation').on('click', onPeriodicAutoGenerationClick);
        $('#tts_narrate_by_paragraphs').on('click', onNarrateByParagraphsClick);
        $('#tts_narrate_user').on('click', onNarrateUserClick);
        $('#tts_multi_voice_enabled').on('click', onMultiVoiceClick);
        $('#tts_apply_regex').on('change', onApplyRegexChange);
        $('#tts_regex_pattern').on('input', onRegexPatternChange);

        $('#playback_rate').on('input', function () {
            const value = $(this).val();
            const formattedValue = Number(value).toFixed(2);
            extension_settings.tts.playback_rate = value;
            $('#playback_rate_counter').val(formattedValue);
            saveSettingsDebounced();
        });

        $('#tts_voices').on('click', onTtsVoicesClick);
        $('#tts_provider').append(
            $('<option />')
                .val('')
                .text(t`[ None ]`),
        );
        for (const provider in ttsProviders) {
            $('#tts_provider').append($('<option />').val(provider).text(provider));
        }
        $('#tts_provider').on('change', onTtsProviderChange);
        $(document).on('click', '.mes_narrate', onNarrateOneMessage);
    }
    await addExtensionControls(); // No init dependencies
    loadSettings(); // Depends on Extension Controls and loadTtsProvider
    loadTtsProvider(extension_settings.tts.currentProvider); // No dependencies
    addAudioControl(); // Depends on Extension Controls
    setInterval(wrapper.update.bind(wrapper), UPDATE_INTERVAL); // Init depends on all the things
    eventSource.on(event_types.MESSAGE_SWIPED, resetTtsPlayback);
    eventSource.on(event_types.CHAT_CHANGED, onChatChanged);
    eventSource.on(event_types.MESSAGE_DELETED, onMessageDeleted);
    eventSource.on(event_types.GROUP_UPDATED, onChatChanged);
    eventSource.on(event_types.GENERATION_STARTED, onGenerationStarted);
    eventSource.on(event_types.GENERATION_ENDED, onGenerationEnded);
    eventSource.makeLast(event_types.CHARACTER_MESSAGE_RENDERED, (messageId) => onMessageEvent(messageId));
    eventSource.makeLast(event_types.USER_MESSAGE_RENDERED, (messageId) => onMessageEvent(messageId));
    SlashCommandParser.addCommandObject(
        SlashCommand.fromProps({
            name: 'speak',
            callback: async (args, value) => {
                await onNarrateText(args, value);
                return '';
            },
            aliases: ['narrate', 'tts'],
            namedArgumentList: [
                SlashCommandNamedArgument.fromProps({
                    name: 'voice',
                    description: 'character voice name',
                    typeList: [ARGUMENT_TYPE.STRING],
                    isRequired: false,
                    enumProvider: () =>
                        Object.keys(voiceMap).map(
                            (voiceName) => new SlashCommandEnumValue(voiceName, null, enumTypes.enum, enumIcons.voice),
                        ),
                }),
            ],
            unnamedArgumentList: [new SlashCommandArgument('text', [ARGUMENT_TYPE.STRING], true)],
            helpString: `
            <div>
                Narrate any text using currently selected character's voice.
            </div>
            <div>
                Use <code>voice="Character Name"</code> argument to set other voice from the voice map.
            </div>
            <div>
                <strong>Example:</strong>
                <ul>
                    <li>
                        <pre><code>/speak voice="Donald Duck" Quack!</code></pre>
                    </li>
                </ul>
            </div>
        `,
        }),
    );

    document.body.appendChild(audioElement);
}
