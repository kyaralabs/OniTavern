import type { IncomingMessage, ServerResponse } from 'node:http';
import ipaddr from 'ipaddr.js';
import ipMatching from 'ip-matching';
import type { RateLimiterRes } from 'rate-limiter-flexible';
import { getConfigValue } from './util.ts';

/** Gets the IP address of the client from the request object. */
export function getIpFromRequest(req: IncomingMessage): string {
    const clientIp = req.socket.remoteAddress;
    // Normalize IPv4-mapped IPv6 addresses to their IPv4 spelling.
    return clientIp ? ipaddr.process(clientIp).toString() : 'unknown';
}

/** Get the client IP address from the request headers. */
export function getRealOrForwardedIp(req: IncomingMessage): string | undefined {
    const xRealIpEnabled = !!getConfigValue('forwardedHeaders.xRealIp', true, 'boolean');
    const cfConnectingIpEnabled = !!getConfigValue('forwardedHeaders.cfConnectingIp', false, 'boolean');
    const xForwardedForEnabled = !!getConfigValue('forwardedHeaders.xForwardedFor', true, 'boolean');

    // Check if X-Real-IP is available
    if (req.headers['x-real-ip'] && xRealIpEnabled) {
        return req.headers['x-real-ip'].toString();
    }

    // Check for CF-Connecting-IP (Cloudflare) if available
    if (req.headers['cf-connecting-ip'] && cfConnectingIpEnabled) {
        return req.headers['cf-connecting-ip'].toString();
    }

    // Check for X-Forwarded-For and parse if available
    if (req.headers['x-forwarded-for'] && xForwardedForEnabled) {
        const ipList = req.headers['x-forwarded-for']
            .toString()
            .split(',')
            .map((ip) => ip.trim());
        return ipList[0];
    }

    // If none of the headers are available, return undefined
    return undefined;
}

/**
 * Gets the IP address of the client, optionally including the real/forwarded IP from headers.
 * Most common use cases: key for rate limiter, logging, etc. where you want to have the real client IP if behind a reverse proxy.
 * @param includeHeaderIp Whether to include the real/forwarded IP from headers
 * @returns IP address of the client (will include "forwarded" info if includeHeaderIp is true and headers are present)
 */
export function getIpAddress(request: IncomingMessage, includeHeaderIp: boolean): string {
    const socketIp = getIpFromRequest(request);
    const forwardedIp = includeHeaderIp && getRealOrForwardedIp(request);
    return forwardedIp ? `${socketIp} (forwarded: ${forwardedIp})` : socketIp;
}

/**
 * Checks if the request is coming from a Firefox browser.
 * @returns True if the request is from Firefox, false otherwise.
 */
export function isFirefox(req: IncomingMessage): boolean {
    const userAgent = req.headers['user-agent'] || '';
    return /firefox/i.test(userAgent);
}

/**
 * Filters and validates IP patterns.
 * @param formatLog The function to format the warning message for invalid entries
 */
export function filterValidIpPatterns(
    entries: string[],
    formatLog: (entry: string, message: string) => string,
): string[] {
    const validEntries: string[] = [];

    if (!Array.isArray(entries)) {
        return validEntries;
    }

    for (const entry of entries) {
        try {
            // This will throw if the entry is not a valid IP or CIDR
            ipMatching.getMatch(entry);
            validEntries.push(entry);
        } catch (e) {
            console.warn(formatLog(entry, (e instanceof Error && e.message) || 'Unknown error'));
        }
    }

    return validEntries;
}

/** Set the wait in whole seconds before the client can try again. */
export function retryAfter(response: ServerResponse, rateLimit: RateLimiterRes): void {
    if (response.headersSent) return;
    const seconds = Math.ceil(rateLimit.msBeforeNext / 1000);
    response.setHeader('Retry-After', String(seconds));
}
