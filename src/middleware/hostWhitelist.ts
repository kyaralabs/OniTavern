import path from 'node:path';
import { isHostAllowed, hostValidationMiddleware } from 'host-validation-middleware';
import { type Middleware, nodeMiddleware } from '../routing.js';
import { color, getConfigValue, safeReadFileSync } from '../util.js';

const knownHosts = new Set<string | undefined>();
const maxKnownHosts = 1000;

const hostWhitelistEnabled = !!getConfigValue('hostWhitelist.enabled', false);
const hostWhitelist: readonly string[] = Object.freeze(getConfigValue('hostWhitelist.hosts', []));
const hostWhitelistScan = !!getConfigValue('hostWhitelist.scan', false, 'boolean');

const validationMiddleware = nodeMiddleware(
    hostValidationMiddleware({
        allowedHosts: hostWhitelist,
        generateErrorMessage: () =>
            safeReadFileSync(path.join(globalThis.DATA_ROOT, '_errors', 'host-not-allowed.html'))?.toString() ?? '',
        errorResponseContentType: 'text/html',
    }),
);

/**
 * Middleware to validate remote hosts.
 * Useful to protect against DNS rebinding attacks.
 */
const hostWhitelistMiddleware: Middleware = (c, next) => {
    const hostValue = c.env.incoming.headers.host;
    if (
        hostWhitelistScan &&
        !isHostAllowed(hostValue, hostWhitelist) &&
        !knownHosts.has(hostValue) &&
        knownHosts.size < maxKnownHosts
    ) {
        const isFirstWarning = knownHosts.size === 0;
        console.warn(color.red('Request from untrusted host:'), hostValue);
        console.warn(`If you trust this host, you can add it to ${color.yellow('hostWhitelist.hosts')} in config.yaml`);
        if (!hostWhitelistEnabled && isFirstWarning) {
            console.warn(
                `To protect against host spoofing, consider setting ${color.yellow('hostWhitelist.enabled')} to true`,
            );
        }
        if (isFirstWarning) {
            console.warn(`To disable this warning, set ${color.yellow('hostWhitelist.scan')} to false`);
        }
        knownHosts.add(hostValue);
    }

    if (!hostWhitelistEnabled) {
        return next();
    }

    return validationMiddleware(c, next);
};

export default hostWhitelistMiddleware;
