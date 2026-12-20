import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

import writeFileAtomic from 'write-file-atomic';

import { createRouter, getUser, send, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { getAllUserHandles, getUserDirectories } from '../users.ts';

const STATS_FILE = 'stats.json';

const monthNames = [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
];

// The client can save partial counts and additional fields. Only the server sets the update time.
type Stats = { timestamp?: number; [key: string]: unknown };
type Generation = { gen_started?: string | number; gen_finished?: string | number };
type ChatLine = Generation & {
    mes?: string;
    is_user?: boolean;
    send_date?: string | number;
    swipes?: string[];
    swipe_info?: Generation[];
};

/** The stats object for each user. */
const STATS = new Map<string, Stats>();
/** The timestamps for each user. */
const TIMESTAMPS = new Map<string, number>();

/**
 * Convert a timestamp to an integer timestamp.
 * This function can handle several different timestamp formats:
 * 1. Date.now timestamps (the number of milliseconds since the Unix Epoch)
 * 2. ST "humanized" timestamps, formatted like `YYYY-MM-DD@HHhMMmSSsMSms`
 * 3. Date strings in the format `Month DD, YYYY H:MMam/pm`
 * 4. ISO 8601 formatted strings
 * 5. Date objects
 *
 * The function returns the timestamp as the number of milliseconds since
 * the Unix Epoch, which can be converted to a JavaScript Date object with new Date().
 * @returns The timestamp in milliseconds since the Unix Epoch, or 0 if the input cannot be parsed.
 * @example
 * // Unix timestamp
 * parseTimestamp(1609459200000);
 * // ST humanized timestamp
 * parseTimestamp("2021-01-01 \@00h 00m 00s 000ms");
 * // Date string
 * parseTimestamp("January 1, 2021 12:00am");
 */
function parseTimestamp(timestamp?: string | number | Date): number {
    if (!timestamp) {
        return 0;
    }

    // Date object
    if (timestamp instanceof Date) {
        return timestamp.getTime();
    }

    // Unix time
    if (typeof timestamp === 'number' || /^\d+$/.test(timestamp)) {
        const unixTime = Number(timestamp);
        const isValid = Number.isFinite(unixTime) && unixTime >= 0;
        if (!isValid) return 0;
        return new Date(unixTime).getTime();
    }

    // ISO 8601 format
    const isoPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
    if (isoPattern.test(timestamp)) {
        return new Date(timestamp).getTime();
    }

    // June 19, 2023 2:20pm uses local time.
    const meridiemDate = timestamp.match(/(\w+)\s(\d{1,2}),\s(\d{4})\s(\d{1,2}):(\d{1,2})(am|pm)/i);
    if (meridiemDate) {
        const [, month, day, year, hour, minute, meridiem] = meridiemDate;
        const monthNum = String(monthNames.indexOf(month) + 1).padStart(2, '0');
        const hour24 = (Number(hour) % 12) + (meridiem.toLowerCase() === 'pm' ? 12 : 0);
        const iso = `${year}-${monthNum}-${day.padStart(2, '0')}T${String(hour24).padStart(2, '0')}:${minute.padStart(2, '0')}:00`;
        return new Date(iso).getTime();
    }

    // ST "humanized" timestamps use UTC. Prefer a match with milliseconds.
    const humanized =
        timestamp.match(/(\d{4})-(\d{1,2})-(\d{1,2})@(\d{1,2})h(\d{1,2})m(\d{1,2})s(\d{1,3})ms/) ??
        timestamp.match(/(\d{4})-(\d{1,2})-(\d{1,2})@(\d{1,2})h(\d{1,2})m(\d{1,2})s/) ??
        timestamp.match(/(\d{4})-(\d{1,2})-(\d{1,2}) @(\d{1,2})h (\d{1,2})m (\d{1,2})s (\d{1,3})ms/);
    if (!humanized) return 0;
    const [, year, month, day, hour, min, sec, ms] = humanized;
    const fraction = ms === undefined ? '' : `.${ms.padStart(3, '0')}`;
    const iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${min.padStart(2, '0')}:${sec.padStart(2, '0')}${fraction}Z`;
    return new Date(iso).getTime();
}

/**
 * Recreates the stats object for a user.
 * @param chatsPath Path to the directory containing the chat files.
 * @param charactersPath Path to the directory containing the character files.
 */
async function recreateStats(handle: string, chatsPath: string, charactersPath: string) {
    console.info('Collecting and creating stats for user:', handle);
    const stats: Record<string, ReturnType<typeof calculateStats>> = {};
    for (const file of await fs.promises.readdir(charactersPath)) {
        if (file.endsWith('.png')) stats[file] = calculateStats(chatsPath, file);
    }
    setCharStats(handle, stats);
    await saveStatsToFile();
}

/**
 * Loads the stats file into memory. If the file doesn't exist or is invalid,
 * initializes stats by collecting and creating them for each character.
 */
export async function init() {
    try {
        const userHandles = await getAllUserHandles();
        for (const handle of userHandles) {
            const directories = getUserDirectories(handle);
            try {
                const statsFilePath = path.join(directories.root, STATS_FILE);
                const statsFileContent = await fs.promises.readFile(statsFilePath, 'utf-8');
                STATS.set(handle, JSON.parse(statsFileContent));
            } catch (err) {
                // If the file doesn't exist or is invalid, initialize stats
                if (err instanceof SyntaxError || (err instanceof Error && 'code' in err && err.code === 'ENOENT')) {
                    await recreateStats(handle, directories.chats, directories.characters);
                } else {
                    throw err; // Rethrow the error if it's something we didn't expect
                }
            }
        }
    } catch (err) {
        console.error('Failed to initialize stats:', err);
    }
    // Save stats every 5 minutes
    setInterval(saveStatsToFile, 5 * 60 * 1000);
}
/**
 * Saves the current state of charStats to a file, only if the data has changed since the last save.
 */
async function saveStatsToFile() {
    const userHandles = await getAllUserHandles();
    for (const handle of userHandles) {
        const charStats = STATS.get(handle);
        if (charStats?.timestamp === undefined) continue;
        const lastSaveTimestamp = TIMESTAMPS.get(handle) || 0;
        if (charStats.timestamp > lastSaveTimestamp) {
            try {
                const directories = getUserDirectories(handle);
                const statsFilePath = path.join(directories.root, STATS_FILE);
                await writeFileAtomic(statsFilePath, JSON.stringify(charStats));
                TIMESTAMPS.set(handle, Date.now());
            } catch (error) {
                console.error('Failed to save stats to file.', error);
            }
        }
    }
}

/**
 * Attempts to save charStats to a file and then terminates the process.
 * If an error occurs during the file write, it logs the error before exiting.
 */
export async function onExit() {
    try {
        await saveStatsToFile();
    } catch (err) {
        console.error('Failed to write stats to file:', err);
    }
}

/**
 * Reads the contents of a file and returns the lines in the file as an array.
 * Unreadable files are logged and contribute no messages.
 */
function readAndParseFile(filepath: string): Array<string> {
    try {
        return fs.readFileSync(filepath, 'utf8').split('\n');
    } catch (error) {
        console.error(`Error reading file at ${filepath}: ${error}`);
        return [];
    }
}

/** Calculates the time difference between two dates. */
function calculateGenTime(gen_started: string | number, gen_finished: string | number): number {
    const startDate = new Date(gen_started);
    const endDate = new Date(gen_finished);
    return Number(endDate) - Number(startDate);
}

/** Counts the number of words in a string. */
function countWordsInString(str: string): number {
    const match = str.match(/\b\w+\b/g);
    return match ? match.length : 0;
}

/**
 * Calculate statistics across a character’s chats, counting repeated messages only once.
 */
function calculateStats(chatsPath: string, item: string) {
    const chatDir = path.join(chatsPath, item.replace('.png', ''));
    const stats = {
        total_gen_time: 0,
        user_word_count: 0,
        non_user_word_count: 0,
        user_msg_count: 0,
        non_user_msg_count: 0,
        total_swipe_count: 0,
        chat_size: 0,
        date_last_chat: 0,
        date_first_chat: new Date('9999-12-31T23:59:59.999Z').getTime(),
    };
    const messageHashes = new Set<string>();

    if (fs.existsSync(chatDir)) {
        for (const chat of fs.readdirSync(chatDir)) {
            const result = calculateTotalGenTimeAndWordCount(chatDir, chat, messageHashes);
            stats.total_gen_time += result.totalGenTime || 0;
            stats.user_word_count += result.userWordCount || 0;
            stats.non_user_word_count += result.nonUserWordCount || 0;
            stats.user_msg_count += result.userMsgCount || 0;
            stats.non_user_msg_count += result.nonUserMsgCount || 0;
            stats.total_swipe_count += result.totalSwipeCount || 0;

            const chatStat = fs.statSync(path.join(chatDir, chat));
            stats.chat_size += chatStat.size;
            stats.date_last_chat = Math.max(stats.date_last_chat, Math.floor(chatStat.mtimeMs));
            stats.date_first_chat = Math.min(stats.date_first_chat, result.firstChatTime);
        }
    }

    return stats;
}

/** Sets the current charStats object. */
function setCharStats(handle: string, stats: Record<string, unknown>) {
    stats.timestamp = Date.now();
    STATS.set(handle, stats);
}

/**
 * Calculates the total generation time and word count for a chat with a character.
 * Malformed lines are logged and skipped.
 * @param chatDir The directory path where character chat files are stored.
 */
function calculateTotalGenTimeAndWordCount(chatDir: string, chat: string, messageHashes: Set<string>) {
    const filepath = path.join(chatDir, chat);
    const lines = readAndParseFile(filepath);

    let totalGenTime = 0;
    let userWordCount = 0;
    let nonUserWordCount = 0;
    let nonUserMsgCount = 0;
    let userMsgCount = 0;
    let totalSwipeCount = 0;
    let firstChatTime = new Date('9999-12-31T23:59:59.999Z').getTime();

    function countMessage(text: string, isUser?: boolean) {
        const words = countWordsInString(text);
        if (isUser) {
            userWordCount += words;
            userMsgCount++;
        } else {
            nonUserWordCount += words;
            nonUserMsgCount++;
        }
    }

    for (const line of lines) {
        if (line.length) {
            try {
                const json: ChatLine = JSON.parse(line);
                if (json.mes) {
                    const hash = crypto.createHash('sha256').update(json.mes).digest('hex');
                    if (messageHashes.has(hash)) {
                        continue;
                    }
                    messageHashes.add(hash);
                }

                if (json.gen_started && json.gen_finished) {
                    const genTime = calculateGenTime(json.gen_started, json.gen_finished);
                    totalGenTime += genTime;

                    if (json.swipes && !json.swipe_info) {
                        // If there are swipes but no swipe_info, estimate the genTime
                        totalGenTime += genTime * json.swipes.length;
                    }
                }

                if (json.mes) {
                    countMessage(json.mes, json.is_user);
                }

                if (json.swipes && json.swipes.length > 1) {
                    totalSwipeCount += json.swipes.length - 1; // Subtract 1 to not count the first swipe
                    for (let i = 1; i < json.swipes.length; i++) {
                        countMessage(json.swipes[i], json.is_user);
                    }
                }

                if (json.swipe_info && json.swipe_info.length > 1) {
                    for (let i = 1; i < json.swipe_info.length; i++) {
                        // Start from the second swipe
                        const swipe = json.swipe_info[i];
                        if (swipe.gen_started && swipe.gen_finished) {
                            totalGenTime += calculateGenTime(swipe.gen_started, swipe.gen_finished);
                        }
                    }
                }

                // If this is the first user message, set the first chat time
                if (json.is_user) {
                    firstChatTime = Math.min(parseTimestamp(json.send_date), firstChatTime);
                }
            } catch (error) {
                console.error(`Error parsing line ${line}: ${error}`);
            }
        }
    }
    return {
        totalGenTime,
        userWordCount,
        nonUserWordCount,
        userMsgCount,
        nonUserMsgCount,
        totalSwipeCount,
        firstChatTime,
    };
}

export const router = createRouter();

router.post('/get', (c) => send(c, STATS.get(getUser(c).profile.handle) || {}));

router.post('/recreate', async (c) => {
    try {
        const { profile, directories } = getUser(c);
        await recreateStats(profile.handle, directories.chats, directories.characters);
        return sendStatus(c, 200);
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/update', (c) => {
    const body = getBody<'POST /api/stats/update'>(c);
    setCharStats(getUser(c).profile.handle, body);
    return sendStatus(c, 200);
});
