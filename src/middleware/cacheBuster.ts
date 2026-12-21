import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Next } from 'hono';
import type { Context, Middleware } from '../routing.ts';
import { DEFAULT_USER } from '../constants.ts';
import { getConfigValue } from '../util.ts';

/**
 * Sets the Clear-Site-Data header to bust the browser cache.
 */
class CacheBuster {
    /** Handles/User-Agents that have already been busted. */
    readonly #keys = new Set<string>();

    /** User agent regex to match against requests. */
    readonly #userAgentRegex: RegExp | null = null;

    /** Whether the cache buster is enabled. */
    readonly #isEnabled: boolean;

    constructor() {
        this.#isEnabled = !!getConfigValue('cacheBuster.enabled', false, 'boolean');
        const userAgentPattern: string = getConfigValue('cacheBuster.userAgentPattern', '');
        if (userAgentPattern) {
            try {
                this.#userAgentRegex = new RegExp(userAgentPattern, 'i');
            } catch {
                console.error('[Cache Buster] Invalid user agent pattern:', userAgentPattern);
            }
        }
    }

    /** Check if the cache should be busted for the given request. */
    shouldBust(request: IncomingMessage, response: ServerResponse): boolean {
        // If disabled with config, don't do anything
        if (!this.#isEnabled) {
            return false;
        }

        // If response headers are already sent or response is ended
        if (response.headersSent || response.writableEnded) {
            console.warn('[Cache Buster] Response ended or headers already sent');
            return false;
        }

        // Bust cache for all requests if no pattern is set.
        return this.#userAgentRegex?.test(request.headers['user-agent'] || '') ?? true;
    }

    #middleware(c: Context, next: Next) {
        const { incoming: request, outgoing: response } = c.env;
        if (!this.#isEnabled) return next();
        const handle = request.user?.profile?.handle || DEFAULT_USER.handle;
        const userAgent = request.headers['user-agent'] || '';
        const hash = crypto.createHash('sha256').update(userAgent).digest('hex');
        const key = `${handle}-${hash}`;

        if (this.#keys.has(key)) {
            return next();
        }

        this.#keys.add(key);
        this.bust(request, response);
        return next();
    }

    /** Middleware to bust the browser cache for the current user. */
    get middleware(): Middleware {
        return this.#middleware.bind(this);
    }

    /** Bust the cache for the given response. */
    bust(request: IncomingMessage, response: ServerResponse): void {
        if (this.shouldBust(request, response)) {
            response.setHeader('Clear-Site-Data', '"cache"');
        }
    }
}

// Export a single instance for the entire application
export default new CacheBuster();
