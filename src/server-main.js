// native node modules
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import dns from 'node:dns';
import process from 'node:process';
import http from 'node:http';
import https from 'node:https';

import cors from 'cors';
import { csrfSync } from 'csrf-sync';
import express from 'express';
import Layer from 'express/lib/router/layer.js';
import compression from 'compression';
import cookieSession from 'cookie-session';
import multer from 'multer';
import responseTime from 'response-time';
import helmet from 'helmet';
import Negotiator from 'negotiator';
import open, { apps } from 'open';

// local library imports
import { serverDirectory } from './server-directory.js';

import { serverEvents, EVENT_NAMES } from './server-events.js';
import {
    initUserStorage,
    getCookieSecret,
    getCookieSessionName,
    ensurePublicDirectoriesExist,
    getUserDirectoriesList,
    migrateUserData,
    requireLoginMiddleware,
    setUserDataMiddleware,
    shouldRedirectToLogin,
    cleanUploads,
    getSessionCookieAge,
    verifySecuritySettings,
    loginPageMiddleware,
    serveUserFile,
    migratePublicOverrides,
} from './users.js';

import { buildLibBundle, removeWebpackCache } from './lib-bundle.js';
import basicAuthMiddleware from './middleware/basicAuth.js';
import getWhitelistMiddleware from './middleware/whitelist.js';
import accessLoggerMiddleware, { getAccessLogPath, migrateAccessLog } from './middleware/accessLogWriter.js';
import initRequestProxy from './request-proxy.js';
import initPrivateRequestFilter from './private-request-filter.js';
import cacheBuster from './middleware/cacheBuster.js';
import hostWhitelistMiddleware from './middleware/hostWhitelist.js';
import userCssMiddleware from './middleware/userCss.js';
import {
    getVersion,
    color,
    removeColorFormatting,
    getSeparator,
    safeReadFileSync,
    setupLogLevel,
    setWindowTitle,
    getConfigValue,
} from './util.js';
import { UPLOADS_DIRECTORY } from './constants.js';

// Routers
import { mount } from './routing.js';
import { router as usersPublicRouter } from './endpoints/users-public.js';
import { init as statsInit, onExit as statsOnExit } from './endpoints/stats.js';
import { checkForNewContent } from './endpoints/content-manager.js';
import { init as settingsInit } from './endpoints/settings.js';
import { ServerStartup, setupPrivateEndpoints } from './server-startup.js';
import { diskCache } from './endpoints/characters.js';
import { deleteRemovedSecrets, migrateFlatSecrets } from './endpoints/secrets.js';
import { migrateGroupChatsMetadataFormat } from './endpoints/groups.js';

// Unrestrict console logs display limit
util.inspect.defaultOptions.maxArrayLength = null;
util.inspect.defaultOptions.maxStringLength = null;
util.inspect.defaultOptions.depth = 4;

/** @type {import('./command-line.js').CommandLineArguments} */
const cliArgs = globalThis.COMMAND_LINE_ARGS;

if (!cliArgs.enableIPv6 && !cliArgs.enableIPv4) {
    console.error("error: You can't disable all internet protocols: at least IPv6 or IPv4 must be enabled.");
    process.exit(1);
}

// Set keep-alive preference for all HTTP/HTTPS requests.
http.globalAgent = new http.Agent({ keepAlive: cliArgs.enableKeepAlive });
https.globalAgent = new https.Agent({ keepAlive: cliArgs.enableKeepAlive });

// Express 4 does not look at what a handler returns, so a handler that failed after an `await` answered nothing and
// stopped the server. Such a failure now goes where an error thrown by a handler goes: to the answer 500.
Layer.prototype.handle_request = function (request, response, next) {
    if (this.handle.length > 3) {
        // A handler of errors: it is not for a request that has none.
        return next();
    }

    try {
        Promise.resolve(this.handle(request, response, next)).catch((error) => {
            if (response.writableEnded) {
                // The answer is complete. Express would close the connection, which could cut it short.
                console.error(error);
            } else {
                // Express reads no reason as no failure, and 'route' or 'router' as where to go on.
                next(error instanceof Error ? error : new Error(`A handler failed with ${util.inspect(error)}`));
            }
        });
    } catch (error) {
        next(error);
    }
};

const app = express();
// The page that Express writes for an error holds the stack of the error, with paths of the server, unless it is
// told that it runs in production. It then holds the name of the status only. The error is still printed.
app.set('env', 'production');
app.use(
    helmet({
        contentSecurityPolicy: false,
    }),
);
app.use(compression());
app.use(responseTime());

// CORS Settings //
const corsEnabled = getConfigValue('cors.enabled', true, 'boolean');
if (corsEnabled) {
    const corsOrigin = getConfigValue('cors.origin', 'null');
    const corsMethods = getConfigValue('cors.methods', ['OPTIONS']);
    const corsAllowedHeaders = getConfigValue('cors.allowedHeaders', []);
    const corsExposedHeaders = getConfigValue('cors.exposedHeaders', []);
    const corsCredentials = getConfigValue('cors.credentials', false, 'boolean');
    const corsMaxAge = getConfigValue('cors.maxAge', null, 'number');

    /** @type {cors.CorsOptions} */
    const corsOptions = {
        origin: corsOrigin,
        methods: corsMethods,
        credentials: corsCredentials,
    };
    if (Array.isArray(corsAllowedHeaders) && corsAllowedHeaders.length > 0) {
        corsOptions.allowedHeaders = corsAllowedHeaders;
    }
    if (Array.isArray(corsExposedHeaders) && corsExposedHeaders.length > 0) {
        corsOptions.exposedHeaders = corsExposedHeaders;
    }
    if (corsMaxAge !== null && Number.isInteger(corsMaxAge)) {
        corsOptions.maxAge = corsMaxAge;
    }
    app.use(cors(corsOptions));
}

if (cliArgs.listen && cliArgs.basicAuthMode) {
    app.use(basicAuthMiddleware);
}

if (cliArgs.whitelistMode) {
    const whitelistMiddleware = await getWhitelistMiddleware();
    app.use(whitelistMiddleware);
}

app.use(hostWhitelistMiddleware);

if (cliArgs.listen) {
    app.use(accessLoggerMiddleware());
}

app.use(
    cookieSession({
        name: getCookieSessionName(),
        sameSite: 'lax',
        httpOnly: true,
        maxAge: getSessionCookieAge(),
        secret: getCookieSecret(globalThis.DATA_ROOT),
    }),
);

app.use(setUserDataMiddleware);

// CSRF Protection //
if (!cliArgs.disableCsrf) {
    const csrfSyncProtection = csrfSync({
        getTokenFromState: (req) => {
            if (!req.session) {
                console.error('(CSRF error) getTokenFromState: Session object not initialized');
                return;
            }
            return req.session.csrfToken;
        },
        getTokenFromRequest: (req) => {
            return req.headers['x-csrf-token']?.toString();
        },
        storeTokenInState: (req, token) => {
            if (!req.session) {
                console.error('(CSRF error) storeTokenInState: Session object not initialized');
                return;
            }
            req.session.csrfToken = token;
        },
        size: 32,
    });

    app.get('/csrf-token', (req, res) => {
        res.json({
            token: csrfSyncProtection.generateToken(req),
        });
    });

    // Customize the error message
    csrfSyncProtection.invalidCsrfTokenError.message = color.red(
        'Invalid CSRF token. Please refresh the page and try again.',
    );
    csrfSyncProtection.invalidCsrfTokenError.stack = undefined;

    app.use(csrfSyncProtection.csrfSynchronisedProtection);
} else {
    console.warn('\nCSRF protection is disabled. This will make your server vulnerable to CSRF attacks.\n');
    app.get('/csrf-token', (req, res) => {
        res.json({
            token: 'disabled',
        });
    });
}

// A body is parsed only for a visitor who passed the checks above: it can be 500 MB.
app.use(express.json({ limit: '500mb' }));
app.use(express.urlencoded({ extended: true, limit: '500mb' }));

// Static files
// Host index page
app.get('/', cacheBuster.middleware, (request, response) => {
    if (shouldRedirectToLogin(request)) {
        const query = request.url.split('?')[1];
        const redirectUrl = query ? `/login?${query}` : '/login';
        return response.redirect(redirectUrl);
    }

    return response.sendFile('index.html', { root: path.join(serverDirectory, 'public') });
});

// Callback endpoint for OAuth PKCE flows (e.g. OpenRouter)
app.get('/callback/:source?', (request, response) => {
    const source = request.params.source;
    const query = request.url.split('?')[1];
    const searchParams = new URLSearchParams();
    source && searchParams.set('source', source);
    query && searchParams.set('query', query);
    const path = `/?${searchParams.toString()}`;
    return response.redirect(307, path);
});

// Host login page
app.get('/login', loginPageMiddleware);

// Host frontend assets
/** @type {import('./lib-bundle.js').LibBundle | null} Built before the server listens, see preSetupTasks. */
let libBundle = null;
// Before the static files, which hold the source of lib.js under the same name.
app.get('/lib.js', async (request, response, next) => {
    if (!libBundle) {
        return response.sendStatus(503);
    }
    try {
        // Sent already compressed: the compression middleware leaves a response with a Content-Encoding alone.
        // Chosen as that middleware chooses: by the browser's preference, then Brotli first.
        const encoding = new Negotiator(request).encoding(['br', 'gzip', 'identity'], ['br', 'gzip']) ?? 'identity';
        const { body, etag } = await libBundle.get(encoding);
        // Added to what Vary holds: with CORS on, `Origin` is already there.
        response.type('js').set({ 'Cache-Control': 'public, max-age=0', ETag: etag }).vary('Accept-Encoding');
        if (encoding !== 'identity') {
            response.set('Content-Encoding', encoding);
        }
        response.send(body);
    } catch (error) {
        next(error);
    }
});
app.use(userCssMiddleware);
app.use(express.static(path.join(serverDirectory, 'public'), {}));

// Public API
app.use('/api/users', mount(usersPublicRouter));

// Everything below this line requires authentication
app.use(requireLoginMiddleware);
app.post('/api/ping', (request, response) => {
    if (request.query.extend && request.session) {
        request.session.touch = Date.now();
    }

    response.sendStatus(204);
});

// File uploads
const uploadsPath = path.join(cliArgs.dataRoot, UPLOADS_DIRECTORY);
app.use(
    multer({
        dest: uploadsPath,
        // Browsers send file names as UTF-8 without saying so; multer would otherwise read them as Latin-1.
        defParamCharset: 'utf8',
        limits: {
            fieldSize: 500 * 1024 * 1024,
            // Multer leaves these unlimited. Field names like a[b][c] or a[999999] can exhaust memory.
            fieldNestingDepth: 10,
            fieldArrayIndexLimit: 1000,
        },
    }).single('avatar'),
);

app.get('/version', async function (_, response) {
    const data = await getVersion();
    response.send(data);
});

// Match the prefix case-insensitively, but keep the spelling of the file inside each user's directory.
app.use('/backgrounds/*', serveUserFile('backgrounds'));
app.use('/characters/*', serveUserFile('characters'));
app.use('/User%20Avatars/*', serveUserFile('avatars'));
app.use('/assets/*', serveUserFile('assets'));
app.use('/user/images/*', serveUserFile('userImages'));
app.use('/user/files/*', serveUserFile('files'));

setupPrivateEndpoints(app);

/**
 * Tasks that need to be run before the server starts listening.
 * @returns {Promise<void>}
 */
async function preSetupTasks() {
    const version = await getVersion();

    // Print formatted header
    console.log();
    console.log(`SillyTavern ${version.pkgVersion}`);
    if (version.gitBranch && version.commitDate) {
        const date = new Date(version.commitDate);
        const localDate = date.toLocaleString('en-US', { timeZoneName: 'short' });
        console.log(`Running '${version.gitBranch}' (${version.gitRevision}) - ${localDate}`);
        if (!version.isLatest && ['staging', 'release'].includes(version.gitBranch)) {
            console.log('INFO: Currently not on the latest commit.');
            console.log(
                "      Run 'git pull' to update. If you have any merge conflicts, run 'git reset --hard' and 'git pull' to reset your branch.",
            );
        }
    }
    console.log();

    const directories = await getUserDirectoriesList();
    await migrateGroupChatsMetadataFormat(directories);
    await checkForNewContent(directories);
    await diskCache.verify(directories);
    migrateFlatSecrets(directories);
    deleteRemovedSecrets(directories);
    cleanUploads();
    migrateAccessLog();

    await settingsInit();
    await statsInit();

    const consoleTitle = process.title;

    let isExiting = false;
    /** @param {number} [code] Exit code */
    const exitProcess = async (code = 0) => {
        if (isExiting) return;
        isExiting = true;
        await statsOnExit();
        diskCache.dispose();
        setWindowTitle(consoleTitle);
        process.exit(code);
    };

    // Set up event listeners for a graceful shutdown
    process.on('SIGINT', () => exitProcess());
    process.on('SIGTERM', () => exitProcess());
    process.on('uncaughtException', (err) => {
        console.error('Uncaught exception:', err);
        // Not 0, so that a service manager or Docker sees the failure, such as a start that could not finish.
        exitProcess(1);
    });

    // Add private request filter.
    const requestFilterOptions = {
        listen: cliArgs.listen,
        enabled: !!getConfigValue('privateAddressWhitelist.enabled', false, 'boolean'),
        privateAddressWhitelist: getConfigValue('privateAddressWhitelist.allowedRanges', ['127.0.0.0/8', '::1/128']),
        logBlocked: !!getConfigValue('privateAddressWhitelist.log.blockedRequests', true, 'boolean'),
        logAllowed: !!getConfigValue('privateAddressWhitelist.log.allowedRequests', false, 'boolean'),
        allowUnresolvedHosts: !!getConfigValue('privateAddressWhitelist.allowUnresolvedHosts', false, 'boolean'),
        enableKeepAlive: cliArgs.enableKeepAlive,
        requestProxyEnabled: !!cliArgs.requestProxyEnabled,
    };
    initPrivateRequestFilter(requestFilterOptions);

    // Add request proxy.
    initRequestProxy({
        enabled: cliArgs.requestProxyEnabled,
        url: cliArgs.requestProxyUrl,
        bypass: cliArgs.requestProxyBypass,
        enableKeepAlive: cliArgs.enableKeepAlive,
        privateRequestFilterEnabled: requestFilterOptions.enabled,
    });

    removeWebpackCache(globalThis.DATA_ROOT);
    reportModelCache(globalThis.DATA_ROOT);
    libBundle = await buildLibBundle();
}

/**
 * Says where the models that OniTavern used to download for its own captioning, classification, embeddings and
 * speech are, if any are left. They take space, but they are the user's files, so they are never deleted here.
 * @param {string} dataRoot Data root directory
 */
function reportModelCache(dataRoot) {
    const cachePath = path.join(dataRoot, '_cache');
    // The models are in one folder per Hugging Face account, such as Xenova. The folder is shared: downloaded
    // tokenizers are files in it, and the character cache is its `characters` folder.
    let modelFolders;
    try {
        modelFolders = fs
            .readdirSync(cachePath, { withFileTypes: true })
            .filter((entry) => entry.isDirectory() && entry.name !== 'characters')
            .map((entry) => path.join(cachePath, entry.name));
    } catch {
        return;
    }

    if (modelFolders.length === 0) {
        return;
    }

    console.log(
        `These folders may hold models downloaded by older versions: ${color.yellow(modelFolders.join(', '))}. OniTavern no longer uses them, so you can delete the ones that hold models.`,
    );
}

/**
 * Tasks that need to be run after the server starts listening.
 * @param {import('./server-startup.js').ServerStartupResult} result The result of the server startup
 * @returns {Promise<void>}
 */
async function postSetupTasks(result) {
    const browserLaunchHostname = await cliArgs.getBrowserLaunchHostname(result);
    const browserLaunchUrl = cliArgs.getBrowserLaunchUrl(browserLaunchHostname);
    const browserLaunchApp = String(getConfigValue('browserLaunch.browser', 'default') ?? '');

    if (cliArgs.browserLaunchEnabled) {
        try {
            function getBrowsers() {
                const isAndroid = process.platform === 'android';
                if (isAndroid) {
                    return {};
                }
                return {
                    firefox: apps.firefox,
                    chrome: apps.chrome,
                    edge: apps.edge,
                    brave: apps.brave,
                };
            }

            const validBrowsers = getBrowsers();
            const appName = validBrowsers[browserLaunchApp.trim().toLowerCase()];
            const openOptions = appName ? { app: { name: appName } } : {};

            console.log(`Launching in a browser: ${browserLaunchApp}...`);
            await open(browserLaunchUrl.toString(), openOptions);
        } catch (error) {
            console.error('Failed to launch the browser. Open the URL manually.', error);
        }
    }

    if (cliArgs.heartbeatInterval > 0) {
        // Convert seconds to milliseconds for the timer
        const intervalMs = cliArgs.heartbeatInterval * 1000;
        const heartbeatPath = path.join(globalThis.DATA_ROOT, 'heartbeat.json');

        console.log(
            `Heartbeat enabled. Updating ${color.green(heartbeatPath)} every ${cliArgs.heartbeatInterval} seconds`,
        );

        const writeHeartbeat = () => {
            try {
                fs.writeFileSync(heartbeatPath, JSON.stringify({ timestamp: Date.now() }));
            } catch (err) {
                console.error(`Failed to write heartbeat file at ${color.green(heartbeatPath)}:`, err.message);
            }
        };

        // Write immediately
        writeHeartbeat();

        // Loop using the converted milliseconds
        setInterval(writeHeartbeat, intervalMs).unref();
    }

    setWindowTitle('SillyTavern WebServer');

    let logListen = 'SillyTavern is listening on';

    if (result.useIPv6 && !result.v6Failed) {
        logListen += color.green(' IPv6: ' + cliArgs.getIPv6ListenUrl().host);
    }

    if (result.useIPv4 && !result.v4Failed) {
        logListen += color.green(' IPv4: ' + cliArgs.getIPv4ListenUrl().host);
    }

    const goToLog = `Go to: ${color.blue(browserLaunchUrl)} to open SillyTavern`;
    const plainGoToLog = removeColorFormatting(goToLog);

    console.log(logListen);
    if (cliArgs.listen) {
        console.log();
        console.log(
            'To limit connections to internal localhost only ([::1] or 127.0.0.1), change the setting in config.yaml to "listen: false".',
        );
        console.log(
            'Check the "access.log" file in the data directory to inspect incoming connections:',
            color.green(getAccessLogPath()),
        );
    }
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');
    console.log(goToLog);
    console.log('\n' + getSeparator(plainGoToLog.length) + '\n');

    setupLogLevel();
    serverEvents.emit(EVENT_NAMES.SERVER_STARTED, { url: browserLaunchUrl });
}

/**
 * Registers a not-found error response if a not-found error page exists. Should only be called after all other middlewares have been registered.
 */
function apply404Middleware() {
    const notFoundWebpage = safeReadFileSync(path.join(globalThis.DATA_ROOT, '_errors', 'url-not-found.html')) ?? '';
    app.use((req, res) => {
        res.status(404).send(notFoundWebpage);
    });
}

/**
 * Sets the DNS resolution order based on the command line arguments.
 */
function setDnsResolutionOrder() {
    if (cliArgs.dnsPreferIPv6) {
        dns.setDefaultResultOrder('ipv6first');
        console.log('Preferring IPv6 for DNS resolution');
    } else {
        dns.setDefaultResultOrder('ipv4first');
        console.log('Preferring IPv4 for DNS resolution');
    }
}

// User storage module needs to be initialized before starting the server
initUserStorage(globalThis.DATA_ROOT)
    .then(setDnsResolutionOrder)
    .then(ensurePublicDirectoriesExist)
    .then(migrateUserData)
    .then(migratePublicOverrides)
    .then(verifySecuritySettings)
    .then(preSetupTasks)
    .then(apply404Middleware)
    .then(() => new ServerStartup(app, cliArgs).start())
    .then(postSetupTasks);
