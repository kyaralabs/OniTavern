// native node modules
import fs from 'node:fs';
import path from 'node:path';
import util from 'node:util';
import dns from 'node:dns';
import process from 'node:process';
import http from 'node:http';
import https from 'node:https';

import cors from 'cors';
import serveStatic from 'serve-static';
import vary from 'vary';
import compression from 'compression';
import onHeaders from 'on-headers';
import helmet from 'helmet';
import Negotiator from 'negotiator';
import open, { apps } from 'open';

// local library imports
import { serverDirectory } from './server-directory.ts';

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

import { buildLibBundle, removeWebpackCache } from './lib-bundle.ts';
import basicAuthMiddleware from './middleware/basicAuth.js';
import getWhitelistMiddleware from './middleware/whitelist.js';
import accessLoggerMiddleware, { getAccessLogPath, migrateAccessLog } from './middleware/accessLogWriter.js';
import initRequestProxy from './request-proxy.js';
import initPrivateRequestFilter from './private-request-filter.js';
import cacheBuster from './middleware/cacheBuster.js';
import hostWhitelistMiddleware from './middleware/hostWhitelist.js';
import { userCssMiddleware } from './middleware/userCss.ts';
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
import { UPLOADS_DIRECTORY } from './constants.ts';

// Routers
import {
    createRouter,
    decodeParam,
    getQuery,
    listener,
    mount,
    nodeMiddleware,
    page,
    redirect,
    requestPath,
    sendFile,
    serverError,
    statusPage,
} from './routing.js';
import { csrfSynchronisedProtection, csrfToken, sessionMiddleware } from './session.js';
import { checkRequests } from './schemas/check.ts';
import { pages, privateRoutes, usersPublic } from './schemas/index.ts';
import { jsonParser, urlencodedParser } from './middleware/request-limits.ts';
import { upload } from './middleware/upload.js';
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

export const app = createRouter();
app.onError(serverError);
app.use(nodeMiddleware(helmet({ contentSecurityPolicy: false })));
app.use(nodeMiddleware(compression()));
app.use(async function responseTime(c, next) {
    const start = performance.now();
    const { outgoing } = c.env;
    // Files and streams can send headers before their handler returns.
    onHeaders(outgoing, () => {
        if (!outgoing.getHeader('X-Response-Time')) {
            outgoing.setHeader('X-Response-Time', (performance.now() - start).toFixed(3) + 'ms');
        }
    });
    await next();
});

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
    app.use(nodeMiddleware(cors(corsOptions)));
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
    sessionMiddleware({
        name: getCookieSessionName(),
        maxAge: getSessionCookieAge(),
        secret: getCookieSecret(globalThis.DATA_ROOT),
    }),
);

app.use(setUserDataMiddleware);

// GET and HEAD can finish before the private upload middleware, even on a static file.
const rejectFiles = upload();
app.use(async function checkReadRequests(c, next) {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return rejectFiles(c, next);
    await next();
});

// CSRF Protection //
if (!cliArgs.disableCsrf) {
    app.get('/csrf-token', csrfToken);
    app.use(csrfSynchronisedProtection);
} else {
    console.warn('\nCSRF protection is disabled. This will make your server vulnerable to CSRF attacks.\n');
    app.get('/csrf-token', (c) => page(c, JSON.stringify({ token: 'disabled' }), 'application/json; charset=utf-8'));
}

// Keep parsing after CSRF and private uploads after sign-in.
app.use(jsonParser);
app.use(urlencodedParser);

// Tests collect every mismatch separately, including repeats, without changing HTTP responses.
const schemaLog = process.env.ONITAVERN_TEST_SCHEMA_LOG;
const reportSchemaIssue = schemaLog
    ? (/** @type {string} */ message) => fs.appendFileSync(schemaLog, message + '\n')
    : undefined;
// Page and ping queries are ready here. Check bodies after their respective multipart guards.
app.use(checkRequests(pages, reportSchemaIssue));

const publicRoot = path.join(serverDirectory, 'public');
app.get('/', cacheBuster.middleware, (c) => {
    const { incoming } = c.env;
    if (shouldRedirectToLogin(incoming)) {
        const query = incoming.url?.split('?')[1];
        return redirect(c, query ? '/login?' + query : '/login');
    }
    return sendFile(c, 'index.html', { root: publicRoot });
});

// Decode before method selection, as a malformed callback used to fail even on POST.
app.use('/callback/:source?', async function decodeCallback(c, next) {
    const encoded = requestPath(c.env.incoming).split('/')[2] ?? '';
    c.set('source', decodeParam(encoded));
    await next();
});
app.get('/callback/:source?', (c) => {
    const source = c.get('source');
    const query = c.env.incoming.url?.split('?')[1];
    const search = new URLSearchParams();
    if (source) search.set('source', source);
    if (query) search.set('query', query);
    return redirect(c, '/?' + search, 307);
});

// Host login page
app.get('/login', loginPageMiddleware);

// Host frontend assets
/** @type {import('./lib-bundle.ts').LibBundle | null} Built before the server listens, see preSetupTasks. */
let libBundle = null;
// Before the static files, which hold the source of lib.js under the same name.
app.get('/lib.js', async (c) => {
    if (!libBundle) return statusPage(c, 503);
    const { incoming, outgoing } = c.env;
    const encoding = new Negotiator(incoming).encoding(['br', 'gzip', 'identity'], ['br', 'gzip']) ?? 'identity';
    const { body, etag } = await libBundle.get(encoding);
    outgoing.setHeader('Cache-Control', 'public, max-age=0');
    vary(outgoing, 'Accept-Encoding');
    if (encoding !== 'identity') outgoing.setHeader('Content-Encoding', encoding);
    return page(c, body, 'application/javascript; charset=utf-8', 200, etag);
});
app.use(userCssMiddleware);
app.use(nodeMiddleware(serveStatic(publicRoot)));

app.on(
    'POST',
    usersPublicRouter.routes.map((route) => '/api/users' + route.path),
    rejectFiles,
    checkRequests(usersPublic, reportSchemaIssue),
);
mount(app, '/api/users', usersPublicRouter);
app.use(requireLoginMiddleware);
app.post('/api/ping', rejectFiles, (c) => {
    const { incoming } = c.env;
    if (getQuery(c).extend && incoming.session) incoming.session.touch = Date.now();
    return statusPage(c, 204);
});

app.use(upload(path.join(cliArgs.dataRoot, UPLOADS_DIRECTORY)));
app.use(checkRequests(privateRoutes, reportSchemaIssue));
app.get('/version', async (c) => page(c, JSON.stringify(await getVersion()), 'application/json; charset=utf-8'));

app.all('/backgrounds/*', serveUserFile('backgrounds'));
app.all('/characters/*', serveUserFile('characters'));
app.all('/user%20avatars/*', serveUserFile('avatars'));
app.all('/assets/*', serveUserFile('assets'));
app.all('/user/images/*', serveUserFile('userImages'));
app.all('/user/files/*', serveUserFile('files'));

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
    app.notFound((c) => page(c, notFoundWebpage, 'text/html; charset=utf-8', 404));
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
    .then(() => new ServerStartup(listener(app), cliArgs).start())
    .then(postSetupTasks);
