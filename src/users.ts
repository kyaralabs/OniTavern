// Native Node Modules
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { setTimeout as delay } from 'node:timers/promises';

// Dependencies
import contentDisposition from 'content-disposition';
import storage from 'node-persist';
import mime from 'mime-types';
import type { Next } from 'hono';
import { routePath } from 'hono/route';
import { ZipArchive } from 'archiver';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import sanitize from 'sanitize-filename';
import ipMatching from 'ip-matching';

import {
    USER_DIRECTORY_TEMPLATE,
    DEFAULT_USER,
    PUBLIC_DIRECTORIES,
    SETTINGS_FILE,
    UPLOADS_DIRECTORY,
} from './constants.ts';
import {
    getConfigValue,
    color,
    generateTimestamp,
    invalidateFirefoxCache,
    isPathUnderParent,
    setPermissionsSync,
} from './util.ts';
import {
    type Context,
    type Incoming,
    type Middleware,
    decodeParam,
    queryOf,
    redirect,
    requestPath,
    sendFile,
    statusPage,
} from './routing.ts';
import { allowKeysExposure, SECRETS_FILE } from './endpoints/secrets.ts';
import { serverDirectory } from './server-directory.ts';
import { filterValidIpPatterns, getIpFromRequest } from './http-common.ts';

const KEY_PREFIX = 'user:';
const AVATAR_PREFIX = 'avatar:';
const ENABLE_ACCOUNTS = getConfigValue('enableUserAccounts', false, 'boolean');
const AUTHELIA_AUTH = getConfigValue('sso.autheliaAuth', false, 'boolean');
const AUTHENTIK_AUTH = getConfigValue('sso.authentikAuth', false, 'boolean');
const PER_USER_BASIC_AUTH = getConfigValue('perUserBasicAuth', false, 'boolean');
const TRUSTED_PROXIES = filterValidIpPatterns(
    getConfigValue('sso.trustedProxies', ['127.0.0.1', '::1']) ?? [],
    (entry, message) =>
        `${color.red('Warning')}: Ignoring invalid sso.trustedProxies entry ${color.yellow(entry)} - ${message}`,
);

/** Cache for user directories. */
const DIRECTORIES_CACHE = new Map<string, UserDirectoryList>();
const PUBLIC_USER_AVATAR = '/img/default-user.png';
const COOKIE_SECRET_PATH = 'cookie-secret.txt';

export type User = {
    /** The user's short handle. Used for directories and other references */
    handle: string;
    /** The user's name. Displayed in the UI */
    name: string;
    /** The timestamp when the user was created */
    created: number;
    /** Scrypt hash of the user's password */
    password: string;
    /** Salt used for hashing the password */
    salt: string;
    /** Whether the user is enabled */
    enabled: boolean;
    /** Whether the user is an admin (can manage other users) */
    admin: boolean;
};

/** Public account information. Only the admin view includes privileges and status. */
export type UserViewModel = Pick<User, 'handle' | 'name' | 'created'> &
    Partial<Pick<User, 'admin' | 'enabled'>> & {
        avatar: string;
        /** Whether the user is password protected. */
        password: boolean;
    };

/** Absolute paths for the signed-in user, keyed by their entries in the directory template. */
export type UserDirectoryList = Record<keyof typeof USER_DIRECTORY_TEMPLATE, string>;

/** Ensures that the content directories exist. */
export async function ensurePublicDirectoriesExist(): Promise<UserDirectoryList[]> {
    for (const dir of Object.values(PUBLIC_DIRECTORIES)) {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    }

    const directoriesList = await getUserDirectoriesList();
    for (const userDirectories of directoriesList) {
        for (const dir of Object.values(userDirectories)) {
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
        }
    }
    return directoriesList;
}

/** Prints an error message and exits the process if necessary */
function logSecurityAlert(message: string): void {
    const { basicAuthMode, whitelistMode } = globalThis.COMMAND_LINE_ARGS;
    if (basicAuthMode || whitelistMode) return; // safe!
    console.error(color.red(message));
    if (getConfigValue('securityOverride', false, 'boolean')) {
        console.warn(color.red("Security has been overridden. If it's not a trusted network, change the settings."));
        return;
    }
    process.exit(1);
}

/** Verifies the security settings and prints warnings if necessary */
export async function verifySecuritySettings(): Promise<void> {
    const { listen, basicAuthMode } = globalThis.COMMAND_LINE_ARGS;

    // Skip all security checks as listen is set to false
    if (!listen) {
        return;
    }

    if (!ENABLE_ACCOUNTS) {
        logSecurityAlert(
            'Your current SillyTavern configuration is insecure (listening to non-localhost). Enable whitelisting, basic authentication or user accounts.',
        );
    }

    const users = ENABLE_ACCOUNTS ? await readUserAccounts() : [];
    const unprotectedUsers = users.filter((user) => user.enabled && !user.password);
    const unprotectedAdminUsers = unprotectedUsers.filter((x) => x.admin);

    if (unprotectedUsers.length > 0) {
        console.warn(color.blue('A friendly reminder that the following users are not password protected:'));
        unprotectedUsers
            .map((x) => `${color.yellow(x.handle)} ${color.red(x.admin ? '(admin)' : '')}`)
            .forEach((x) => console.warn(x));
        console.log();
        console.warn(
            `Consider setting a password in the admin panel or by using the ${color.blue('recover.js')} script.`,
        );
        console.log();

        if (unprotectedAdminUsers.length > 0) {
            logSecurityAlert(
                'If you are not using basic authentication or whitelisting, you should set a password for all admin users.',
            );
        }
    }

    if (basicAuthMode) {
        if (PER_USER_BASIC_AUTH && !ENABLE_ACCOUNTS) {
            console.error(
                color.red(
                    'Per-user basic authentication is enabled, but user accounts are disabled. This configuration may be insecure.',
                ),
            );
        } else if (!PER_USER_BASIC_AUTH) {
            const basicAuthUserName = getConfigValue('basicAuthUser.username', '');
            const basicAuthUserPassword = getConfigValue('basicAuthUser.password', '');
            if (!basicAuthUserName || !basicAuthUserPassword) {
                console.warn(
                    color.yellow('Basic Authentication is enabled, but username or password is not set or empty!'),
                );
            }
        }
    }
}

export function cleanUploads() {
    try {
        const uploadsPath = path.join(globalThis.DATA_ROOT, UPLOADS_DIRECTORY);
        if (fs.existsSync(uploadsPath)) {
            const uploads = fs.readdirSync(uploadsPath);

            if (!uploads.length) {
                return;
            }

            console.debug(`Cleaning uploads folder (${uploads.length} files)`);
            uploads.forEach((file) => {
                const pathToFile = path.join(uploadsPath, file);
                fs.unlinkSync(pathToFile);
            });
        }
    } catch (err) {
        console.error(err);
    }
}

/** Gets a list of all user directories. */
export async function getUserDirectoriesList(): Promise<UserDirectoryList[]> {
    const userHandles = await getAllUserHandles();
    return userHandles.map(getUserDirectories);
}

/**
 * Perform migration from the old user data format to the new one.
 */
export async function migrateUserData() {
    const publicDirectory = path.join(process.cwd(), 'public');

    // No need to migrate if the characters directory doesn't exist
    if (!fs.existsSync(path.join(publicDirectory, 'characters'))) {
        return;
    }

    const TIMEOUT = 10;

    console.log();
    console.log(color.magenta('Preparing to migrate user data...'));
    console.log(`Migrating public data to the ${globalThis.DATA_ROOT} directory.`);
    console.log('This process may take a while depending on the amount of data to move.');
    console.log(`Backups will be placed in the ${PUBLIC_DIRECTORIES.backups} directory.`);
    console.log(`The process will start in ${TIMEOUT} seconds. Press Ctrl+C to cancel.`);

    for (let i = TIMEOUT; i > 0; i--) {
        console.log(`${i}...`);
        await delay(1000);
    }

    console.log(color.magenta('Starting migration... Do not interrupt the process!'));

    const userDirectories = getUserDirectories(DEFAULT_USER.handle);

    const dataMigrationMap = [
        {
            old: path.join(publicDirectory, 'assets'),
            new: userDirectories.assets,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'backgrounds'),
            new: userDirectories.backgrounds,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'characters'),
            new: userDirectories.characters,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'chats'),
            new: userDirectories.chats,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'group chats'),
            new: userDirectories.groupChats,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'groups'),
            new: userDirectories.groups,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'OpenAI Settings'),
            new: userDirectories.openAI_Settings,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'QuickReplies'),
            new: userDirectories.quickreplies,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'themes'),
            new: userDirectories.themes,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'user'),
            new: userDirectories.user,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'User Avatars'),
            new: userDirectories.avatars,
            file: false,
        },
        {
            old: path.join(publicDirectory, 'worlds'),
            new: userDirectories.worlds,
            file: false,
        },
        {
            old: path.join(process.cwd(), 'thumbnails'),
            new: userDirectories.thumbnails,
            file: false,
        },
        {
            old: path.join(process.cwd(), 'vectors'),
            new: userDirectories.vectors,
            file: false,
        },
        {
            old: path.join(process.cwd(), 'secrets.json'),
            new: path.join(userDirectories.root, 'secrets.json'),
            file: true,
        },
        {
            old: path.join(publicDirectory, 'settings.json'),
            new: path.join(userDirectories.root, 'settings.json'),
            file: true,
        },
        {
            // Keep legacy statistics in backups without removing or overwriting an existing copy.
            old: path.join(publicDirectory, 'stats.json'),
            new: path.join(userDirectories.root, 'stats.json'),
            file: true,
            copyOnly: true,
        },
    ];

    const currentDate = new Date().toISOString().split('T')[0];
    const backupDirectory = path.join(process.cwd(), PUBLIC_DIRECTORIES.backups, '_migration', currentDate);

    if (!fs.existsSync(backupDirectory)) {
        fs.mkdirSync(backupDirectory, { recursive: true });
    }

    const errors: string[] = [];

    for (const migration of dataMigrationMap) {
        console.log(`Migrating ${migration.old} to ${migration.new}...`);

        try {
            if (!fs.existsSync(migration.old)) {
                console.log(color.yellow(`Skipping migration of ${migration.old} as it does not exist.`));
                continue;
            }

            const options = { recursive: !migration.file, force: !migration.copyOnly };
            fs.cpSync(migration.old, migration.new, options);
            fs.cpSync(migration.old, path.join(backupDirectory, path.basename(migration.old)), options);
            if (!migration.copyOnly) fs.rmSync(migration.old, { recursive: true, force: true });
        } catch (error) {
            console.error(
                color.red(`Error migrating ${migration.old} to ${migration.new}:`),
                error instanceof Error ? error.message : String(error),
            );
            errors.push(migration.old);
        }
    }

    if (errors.length > 0) {
        console.log(color.red('Migration completed with errors. Move the following files manually:'));
        errors.forEach((error) => console.error(error));
    }

    console.log(color.green('Migration completed!'));
}

export async function migratePublicOverrides() {
    const migrationMap = [
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'forbidden-by-whitelist.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'forbidden-by-whitelist.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'host-not-allowed.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'host-not-allowed.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'unauthorized.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'unauthorized.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'error', 'url-not-found.html'),
            newPath: path.join(globalThis.DATA_ROOT, '_errors', 'url-not-found.html'),
        },
        {
            oldPath: path.join(serverDirectory, 'public', 'css', 'user.css'),
            newPath: path.join(globalThis.DATA_ROOT, '_css', 'user.css'),
        },
    ];

    for (const { oldPath, newPath } of migrationMap) {
        try {
            if (fs.existsSync(newPath)) {
                continue;
            }
            if (fs.existsSync(oldPath)) {
                fs.mkdirSync(path.dirname(newPath), { recursive: true });
                fs.cpSync(oldPath, newPath, { force: true });
                fs.unlinkSync(oldPath);
                setPermissionsSync(newPath);
                console.log(`Migrated ${path.basename(oldPath)} to data root.`);
            }
        } catch (error) {
            console.error(`Error migrating ${oldPath} to ${newPath}:`, error);
        }
    }
}

/** Converts a user handle to a storage key. */
export function toKey(handle: string): string {
    return `${KEY_PREFIX}${handle}`;
}

/** Converts a user handle to a storage key for avatars. */
export function toAvatarKey(handle: string): string {
    return `${AVATAR_PREFIX}${handle}`;
}

/** Initializes the user storage. */
export async function initUserStorage(dataRoot: string): Promise<void> {
    console.log('Using data root:', color.green(dataRoot));
    await storage.init({
        dir: path.join(dataRoot, '_storage'),
        ttl: false, // Never expire
        expiredInterval: 0,
    });

    const keys = await getAllUserHandles();

    // If there are no users, create the default user
    if (keys.length === 0) {
        await storage.setItem(toKey(DEFAULT_USER.handle), DEFAULT_USER);
    }
}

/** Get the cookie secret from the config. If it doesn't exist, generate a new one. */
export function getCookieSecret(dataRoot: string): string {
    const cookieSecretPath = path.join(dataRoot, COOKIE_SECRET_PATH);

    if (fs.existsSync(cookieSecretPath)) {
        const stat = fs.statSync(cookieSecretPath);
        if (stat.size > 0) {
            return fs.readFileSync(cookieSecretPath, 'utf8');
        }
    }

    // Legacy installations stored the secret in config.yaml.
    const oldSecret = getConfigValue('cookieSecret', '');
    if (oldSecret) {
        console.log('Migrating cookie secret from config.yaml...');
        writeFileAtomicSync(cookieSecretPath, oldSecret, { encoding: 'utf8' });
        return oldSecret;
    }

    console.warn(color.yellow('Cookie secret is missing from data root. Generating a new one...'));
    const secret = crypto.randomBytes(64).toString('base64');
    writeFileAtomicSync(cookieSecretPath, secret, { encoding: 'utf8' });
    return secret;
}

/** Generates a random password salt. */
export function getPasswordSalt(): string {
    return crypto.randomBytes(16).toString('base64');
}

/** Get the session name for the current server. */
export function getCookieSessionName(): string {
    // Get server hostname and hash it to generate a session suffix
    const hostname = os.hostname() || 'localhost';
    const suffix = crypto.createHash('sha256').update(hostname).digest('hex').slice(0, 8);
    return `session-${suffix}`;
}

export function getSessionCookieAge() {
    // Defaults to "no expiration" if not set
    const configValue = getConfigValue('sessionTimeout', -1, 'number');

    // Convert to milliseconds
    if (configValue > 0) {
        return configValue * 1000;
    }

    // "No expiration" is just 400 days as per RFC 6265
    if (configValue < 0) {
        return 400 * 24 * 60 * 60 * 1000;
    }

    // 0 means session cookie is deleted when the browser session ends
    // (depends on the implementation of the browser)
    return undefined;
}

/** Hashes a password using scrypt with the provided salt. */
export function getPasswordHash(password: string, salt: string): string {
    return crypto.scryptSync(password.normalize(), salt, 64).toString('base64');
}

export function matchesAccountPassword(user: User, password: string | null | undefined): boolean {
    if (!user.password) return true;
    return password != null && user.password === getPasswordHash(password, user.salt);
}

/** Six digits, including any leading zeroes, for password recovery and account resets. */
export function generateAccountCode(): string {
    return Array.from({ length: 6 }, () => crypto.randomInt(0, 10)).join('');
}

/** Gets a list of all user handles. */
export async function getAllUserHandles(): Promise<string[]> {
    const keys = await storage.keys((x) => x.key.startsWith(KEY_PREFIX));
    return keys.map((key) => key.slice(KEY_PREFIX.length));
}

/** Gets the directories listing for the provided user. */
export function getUserDirectories(handle: string): UserDirectoryList {
    const cached = DIRECTORIES_CACHE.get(handle);
    if (cached) return cached;

    const directories: UserDirectoryList = { ...USER_DIRECTORY_TEMPLATE };
    for (const key of Object.keys(USER_DIRECTORY_TEMPLATE) as (keyof UserDirectoryList)[]) {
        directories[key] = path.join(globalThis.DATA_ROOT, handle, USER_DIRECTORY_TEMPLATE[key]);
    }

    DIRECTORIES_CACHE.set(handle, directories);
    return directories;
}

/** Avatars share the account store but have a different key prefix. */
function readUserAccounts(): Promise<User[]> {
    return storage.values((entry) => entry.key.startsWith(KEY_PREFIX));
}

export function getUserAccount(handle: string): Promise<User | undefined> {
    return storage.getItem(toKey(handle));
}

/** Account records in creation order. */
export async function listUserAccounts(): Promise<User[]> {
    const users = await readUserAccounts();
    return users.sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
}

/** Gets the avatar URL for the provided user. */
export async function getUserAvatar(handle: string): Promise<string> {
    try {
        // Check if the user has a custom avatar
        const avatarKey = toAvatarKey(handle);
        const avatar: string | undefined = await storage.getItem(avatarKey);

        if (avatar) {
            return avatar;
        }

        // Fallback to reading from files if custom avatar is not set
        const directory = getUserDirectories(handle);
        const pathToSettings = path.join(directory.root, SETTINGS_FILE);
        const settings: { power_user?: { default_persona?: string }; user_avatar?: string } = fs.existsSync(
            pathToSettings,
        )
            ? JSON.parse(fs.readFileSync(pathToSettings, 'utf8'))
            : {};
        const avatarFile = settings?.power_user?.default_persona || settings?.user_avatar;
        if (!avatarFile) {
            return PUBLIC_USER_AVATAR;
        }
        const avatarPath = path.join(directory.avatars, sanitize(avatarFile));
        if (!fs.existsSync(avatarPath)) {
            return PUBLIC_USER_AVATAR;
        }
        const mimeType = mime.lookup(avatarPath);
        const base64Content = fs.readFileSync(avatarPath, 'base64');
        return `data:${mimeType};base64,${base64Content}`;
    } catch {
        // Ignore errors
        return PUBLIC_USER_AVATAR;
    }
}

/**
 * Checks if the user should be redirected to the login page.
 * @returns Whether the user should be redirected to the login page
 */
export function shouldRedirectToLogin(request: Incoming): boolean {
    return ENABLE_ACCOUNTS && !request.user;
}

/** Try a single unprotected account, then the configured SSO and basic auth methods. */
async function tryAutoLogin(request: Incoming, basicAuthMode: boolean): Promise<boolean> {
    if (!ENABLE_ACCOUNTS || request.user || !request.session) {
        return false;
    }

    if (!queryOf(request).noauto) {
        if (await singleUserLogin(request)) {
            return true;
        }

        // https://www.authelia.com/integration/trusted-header-sso/introduction/
        if (AUTHELIA_AUTH && (await headerUserLogin(request, 'Remote-User'))) {
            return true;
        }

        // https://docs.goauthentik.io/add-secure-apps/providers/proxy/forward_auth/
        if (AUTHENTIK_AUTH && (await headerUserLogin(request, 'X-Authentik-Username'))) {
            return true;
        }

        if (basicAuthMode && PER_USER_BASIC_AUTH && (await basicUserLogin(request))) {
            return true;
        }
    }

    return false;
}

/** Tries auto-login if there is only one user and it's not password protected. */
async function singleUserLogin(request: Incoming): Promise<boolean> {
    if (!request.session) {
        return false;
    }

    const userHandles = await getAllUserHandles();
    if (userHandles.length === 1) {
        const user = await getUserAccount(userHandles[0]);
        if (user && !user.password) {
            request.session.handle = userHandles[0];
            request.session.version = getAccountVersion(user);
            return true;
        }
    }
    return false;
}

/**
 * Check if the request can authenticate SSO users based on the trusted proxies configuration and the request's IP address.
 * @returns If the request is from a trusted proxy based on the configuration
 */
function isRequestFromTrustedProxy(ip: string): boolean {
    // Bypass magic value check if the user explicitly configured
    if (TRUSTED_PROXIES.length === 1 && TRUSTED_PROXIES[0] === '*') {
        console.warn(
            color.yellow(
                'sso.trustedProxies is set to accept all IPs. This is not recommended for production environments.',
            ),
        );
        return true;
    }

    // If the IP is missing or unknown, we can't trust it
    if (!ip || ip === 'unknown') {
        return false;
    }

    // At least one entry in the trusted proxies list must match the request IP for it to be considered trusted
    for (const entry of TRUSTED_PROXIES) {
        try {
            // This will throw if the entry is not a valid IP or CIDR
            const match = ipMatching.getMatch(entry);
            if (ipMatching.matches(ip, match)) {
                return true;
            }
        } catch (e) {
            continue;
        }
    }

    return false;
}

/** Tries auto-login with a given header. */
async function headerUserLogin(request: Incoming, header: string): Promise<boolean> {
    if (!request.session) {
        return false;
    }

    const remoteUser = request.headers[header.toLowerCase()]?.toString();
    if (!remoteUser) {
        return false;
    }
    console.debug(`Attempting auto-login for user from header ${header}: ${remoteUser}`);

    const ip = getIpFromRequest(request);
    const isTrusted = isRequestFromTrustedProxy(ip);
    if (!isTrusted) {
        console.warn(color.yellow(`Received ${header} header from untrusted IP ${ip}. Ignoring for auto-login.`));
        return false;
    }

    const userHandles = await getAllUserHandles();
    for (const userHandle of userHandles) {
        if (remoteUser.toLowerCase() === userHandle) {
            const user = await getUserAccount(userHandle);
            if (user && user.enabled) {
                request.session.handle = userHandle;
                request.session.version = getAccountVersion(user);
                return true;
            }
        }
    }
    return false;
}

/** Tries auto-login with basic auth username. */
async function basicUserLogin(request: Incoming): Promise<boolean> {
    if (!request.session) {
        return false;
    }

    const authHeader = request.headers.authorization;

    if (!authHeader) {
        return false;
    }

    const [scheme, credentials] = authHeader.split(' ');

    if (scheme !== 'Basic' || !credentials) {
        return false;
    }

    const [username, ...passwordParts] = Buffer.from(credentials, 'base64').toString('utf8').split(':');
    const password = passwordParts.join(':');

    const userHandles = await getAllUserHandles();
    for (const userHandle of userHandles) {
        if (username === userHandle) {
            const user = await getUserAccount(userHandle);
            // Verify pass again here just to be sure
            if (user && user.enabled && user.password && user.password === getPasswordHash(password, user.salt)) {
                request.session.handle = userHandle;
                request.session.version = getAccountVersion(user);
                return true;
            }
        }
    }

    return false;
}

/** Change or clear a password. Keep the current session valid only when it belongs to this account. */
export async function changeUserPassword(
    key: string,
    user: User,
    password: string | null | undefined,
    session: Incoming['session'],
) {
    const salt = password ? getPasswordSalt() : '';
    user.password = password ? getPasswordHash(password, salt) : '';
    user.salt = salt;
    await storage.setItem(key, user);

    if (session && session.handle === user.handle) {
        session.version = getAccountVersion(user);
    }
}

/** Gets the account version tag for the provided user. */
export function getAccountVersion(user: User): string {
    return crypto
        .createHash('shake256', { outputLength: 8 })
        .update(JSON.stringify([user.handle, user.password, user.salt]))
        .digest('hex');
}

export async function setUserDataMiddleware(c: Context, next: Next) {
    const request = c.env.incoming;
    // If user accounts are disabled, use the default user
    if (!ENABLE_ACCOUNTS) {
        const handle = DEFAULT_USER.handle;
        const directories = getUserDirectories(handle);
        request.user = {
            profile: DEFAULT_USER,
            directories,
        };
        return next();
    }

    if (!request.session) {
        console.error('Session not available');
        return statusPage(c, 500);
    }

    // If user accounts are enabled, get the user from the session
    const handle = request.session.handle;
    if (!handle) {
        return next();
    }

    const user = await getUserAccount(handle);

    if (!user) {
        console.error('User not found:', handle);
        return next();
    }

    if (!user.enabled) {
        console.error('User is disabled:', handle);
        return next();
    }

    if (Object.hasOwn(request.session, 'version')) {
        if (request.session.version !== getAccountVersion(user)) {
            console.warn('User data has changed since the session was created. Invalidating session for user:', handle);
            request.session.handle = null;
            request.session.csrfToken = null;
            request.session.version = null;
            request.session = null;
            return statusPage(c, 403);
        }
    } else {
        // If there is no version in the session, it means it's an old session. Upgrade it by adding the version.
        request.session.version = getAccountVersion(user);
    }

    const directories = getUserDirectories(handle);
    request.user = {
        profile: user,
        directories,
    };

    // Both interfaces extend the session on a page load, never on HEAD or an asset request.
    if (request.method === 'GET' && (c.req.path === '/' || c.req.path === '/next')) {
        request.session.touch = Date.now();
    }

    return next();
}

export async function requireLoginMiddleware(c: Context, next: Next) {
    if (!c.env.incoming.user) return statusPage(c, 403);
    await next();
}

export async function loginPageMiddleware(c: Context, next: Next) {
    const request = c.env.incoming;
    function home() {
        const url = new URL(c.req.url);
        if (url.searchParams.has('noauto')) url.searchParams.delete('noauto');
        return redirect(c, (c.req.path === '/next/login' ? '/next' : '/') + url.search);
    }

    if (!ENABLE_ACCOUNTS) {
        console.log('User accounts are disabled. Redirecting to index page.');
        return home();
    }

    try {
        const { basicAuthMode } = globalThis.COMMAND_LINE_ARGS;
        const autoLogin = await tryAutoLogin(request, basicAuthMode);

        if (autoLogin) {
            return home();
        }
    } catch (error) {
        console.error('Error during auto-login:', error);
    }

    return next();
}

export function serveUserFile(key: keyof UserDirectoryList): Middleware {
    return async (c) => {
        const { incoming, outgoing } = c.env;
        const raw = requestPath(incoming);
        // Keep the original case. The wildcard starts after the last slash in the route.
        const start = routePath(c).lastIndexOf('/') + 1;
        if (raw.length < start) return c.notFound();
        const filePath = decodeParam(raw.slice(start));
        try {
            const directory = incoming.user.directories[key];
            const fullPath = path.join(directory, filePath);
            if (!isPathUnderParent(directory, path.resolve(fullPath))) return statusPage(c, 403);
            if (!fs.existsSync(fullPath)) return statusPage(c, 404);
            invalidateFirefoxCache(filePath, incoming, outgoing);
            return sendFile(c, filePath, { root: directory });
        } catch {
            return statusPage(c, 500);
        }
    };
}

/**
 * Creates an archive of the user's data root directory.
 * @returns Promise that resolves when the archive is created
 */
export async function createBackupArchive(handle: string, response: import('node:http').ServerResponse): Promise<void> {
    const directories = getUserDirectories(handle);

    console.info('Backup requested for', handle);
    const archive = new ZipArchive();

    archive.on('error', function (err) {
        if (response.headersSent) return response.destroy(err);
        response.statusCode = 500;
        response.setHeader('Content-Type', 'application/json; charset=utf-8');
        response.end(JSON.stringify({ error: err.message }));
    });

    // On stream closed we can end the request
    archive.on('end', function () {
        console.info('Archive wrote %d bytes', archive.pointer());
        response.end();
    });

    const timestamp = generateTimestamp();

    // Set the archive name
    response.setHeader('Content-Type', 'application/zip');
    response.setHeader('Content-Disposition', contentDisposition(`${handle}-${timestamp}.zip`));

    // This is the streaming magic
    archive.pipe(response);

    // Append files from a sub-directory, putting its contents at the root of archive
    const ignore = allowKeysExposure ? [] : [SECRETS_FILE, 'backups/secrets_migration_*.json'];
    archive.glob('**/*', {
        cwd: directories.root,
        follow: false,
        stat: true,
        dot: true,
        ignore,
    });
    archive.finalize();
}
