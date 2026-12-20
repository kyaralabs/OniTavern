import path from 'node:path';
import fs from 'node:fs';
import process from 'node:process';
import dns from 'node:dns';
import Handlebars from 'handlebars';
import ipMatching from 'ip-matching';
import isDocker from 'is-docker';

import { type Middleware, page, requestPath } from '../routing.js';
import { filterValidIpPatterns, getIpFromRequest, getRealOrForwardedIp } from '../http-common.ts';
import { color, getConfigValue, safeReadFileSync } from '../util.js';

const whitelistPath = path.join(process.cwd(), './whitelist.txt');
const enableForwardedWhitelist = !!getConfigValue('enableForwardedWhitelist', false, 'boolean');
const whitelistDockerHosts = !!getConfigValue('whitelistDockerHosts', true, 'boolean');

let whitelist: string[] = getConfigValue('whitelist', []);

if (fs.existsSync(whitelistPath)) {
    console.warn(color.yellow('whitelist.txt is deprecated and will be removed in a future release.'));
    console.warn(
        color.yellow(
            'Please migrate its contents to the whitelist field in config.yaml. See the documentation for more details.',
        ),
    );
    try {
        const whitelistTxt = fs.readFileSync(whitelistPath, 'utf-8');
        whitelist = whitelistTxt
            .split('\n')
            .filter((ip) => ip)
            .map((ip) => ip.trim());
    } catch {
        // Ignore errors that may occur when reading the whitelist (e.g. permissions)
    }
}

whitelist = filterValidIpPatterns(
    whitelist,
    (entry, message) => `${color.red('Warning')}: Ignoring invalid whitelist entry ${color.yellow(entry)} - ${message}`,
);

/**
 * Resolves the IP addresses of Docker hostnames and adds them to the whitelist.
 */
async function addDockerHostsToWhitelist(): Promise<void> {
    if (!whitelistDockerHosts || !isDocker()) {
        return;
    }

    const whitelistHosts = ['host.docker.internal', 'gateway.docker.internal'];

    for (const entry of whitelistHosts) {
        try {
            const result = await dns.promises.lookup(entry);
            console.info(
                `Resolved whitelist hostname ${color.green(entry)} to IPv${result.family} address ${color.green(result.address)}`,
            );
            whitelist.push(result.address);
        } catch (e) {
            console.warn(
                `Failed to resolve whitelist hostname ${color.red(entry)}: ${e instanceof Error ? e.message : String(e)}`,
            );
        }
    }
}

/**
 * Returns a middleware function that checks if the client IP is in the whitelist.
 */
export default async function getWhitelistMiddleware(): Promise<Middleware> {
    const forbiddenWebpage = Handlebars.compile(
        safeReadFileSync(path.join(globalThis.DATA_ROOT, '_errors', 'forbidden-by-whitelist.html')) ?? '',
    );

    const noLogPaths = ['/favicon.ico'];

    await addDockerHostsToWhitelist();

    function isIPInWhitelist(ip: string): boolean {
        return whitelist.some((pattern) => ipMatching.matches(ip, ipMatching.getMatch(pattern)));
    }

    return async function whitelistMiddleware(c, next) {
        const req = c.env.incoming;
        const clientIp = getIpFromRequest(req);
        const forwardedIp = enableForwardedWhitelist && getRealOrForwardedIp(req);
        const userAgent = req.headers['user-agent'];

        if (!isIPInWhitelist(clientIp) || (forwardedIp && !isIPInWhitelist(forwardedIp))) {
            // Log the connection attempt with real IP address
            const ipDetails = forwardedIp ? `${clientIp} (forwarded from ${forwardedIp})` : clientIp;

            if (!noLogPaths.includes(requestPath(req))) {
                console.warn(
                    color.red(
                        `Blocked connection from ${ipDetails}; User Agent: ${userAgent}\n\tTo allow this connection, add its IP address to the whitelist or disable whitelist mode by editing config.yaml in the root directory of your SillyTavern installation.\n`,
                    ),
                );
            }

            return page(c, forbiddenWebpage({ ipDetails }), 'text/html; charset=utf-8', 403);
        }
        return next();
    };
}
