import net from 'node:net';
import tls from 'node:tls';
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import ipMatch, { type IPMatch } from 'ip-matching';
import { Agent, type AgentConnectOpts } from 'agent-base';
import { color } from './util.js';
import { filterValidIpPatterns } from './http-common.ts';

const LOG_HEADER = '[Private Request Filter]';

const privateIpRanges: IPMatch[] = [
    // Loopback (IPv4)
    ipMatch.getMatch('127.0.0.0/8'),
    // Class A private network
    ipMatch.getMatch('10.0.0.0/8'),
    // Class B private network
    ipMatch.getMatch('172.16.0.0/12'),
    // Class C private network
    ipMatch.getMatch('192.168.0.0/16'),
    // Link-local address (IPv4)
    ipMatch.getMatch('169.254.0.0/16'),
    // Loopback (IPv6)
    ipMatch.getMatch('::1/128'),
    // Unique local address (IPv6)
    ipMatch.getMatch('fc00::/7'),
    // Link-local address (IPv6)
    ipMatch.getMatch('fe80::/10'),
];

type AgentOptions = {
    /** Private IP addresses or CIDR ranges to allow. */
    privateAddressWhitelist: string[];
    logBlocked: boolean;
    logAllowed: boolean;
    allowUnresolvedHosts: boolean;
    enableKeepAlive?: boolean;
};

type FilterOptions = AgentOptions & {
    /** Warn when listening for incoming requests without the filter. */
    listen: boolean;
    enabled: boolean;
    /** Whether a request proxy owns outbound routing. */
    requestProxyEnabled?: boolean;
};

/**
 * Custom HTTP/HTTPS agent that blocks requests to private IP addresses unless they are explicitly allowed in the private address whitelist.
 * This is used to prevent Server-Side Request Forgery (SSRF) attacks by ensuring that the server cannot make requests to internal services or resources that are not intended to be exposed.
 * The agent checks if the target host resolves to a private IP address and blocks the request if it does, unless the IP address is included in the private address whitelist.
 * The private address whitelist can contain specific IP addresses or CIDR ranges that are allowed to be accessed even if they fall within private IP ranges.
 */
class PrivateRequestAgent extends Agent {
    readonly privateAddressWhitelist: readonly IPMatch[];
    readonly logBlocked: boolean;
    readonly logAllowed: boolean;
    readonly allowUnresolvedHosts: boolean;

    constructor(
        options: AgentOptions = {
            privateAddressWhitelist: [],
            logBlocked: true,
            logAllowed: false,
            allowUnresolvedHosts: false,
            enableKeepAlive: false,
        },
    ) {
        super({ keepAlive: options.enableKeepAlive });

        const whitelist = filterValidIpPatterns(
            options.privateAddressWhitelist,
            (entry, message) =>
                `${color.red('Warning')}: Ignoring invalid private whitelist entry ${color.yellow(entry)} - ${message}`,
        );
        this.privateAddressWhitelist = Object.freeze(whitelist.map((pattern) => ipMatch.getMatch(pattern)));
        this.allowUnresolvedHosts = options.allowUnresolvedHosts;
        this.logBlocked = options.logBlocked;
        this.logAllowed = options.logAllowed;
    }

    #isPrivateIp(address: string): boolean {
        return privateIpRanges.some((range) => range.matches(address));
    }

    #isAllowedPrivateAddress(address: string): boolean {
        // Permit the request if the private IP address is in the whitelist
        return this.privateAddressWhitelist.some((match) => match.matches(address));
    }

    /** Connect method that checks if the target host resolves to a private IP address and blocks the request if it does. */
    async connect(_req: http.ClientRequest, options: AgentConnectOpts) {
        /** Raise an error and log it if necessary. */
        const raiseError = (message: string, log = true): never => {
            if (log) {
                console.error(color.red(LOG_HEADER), message);
            }
            throw new Error(message);
        };

        /**
         * Establish a connection to the target host using either TLS or a regular socket based on the options provided.
         * @param hostOverride Pass a host to override the one in options when connecting.
         */
        const connect = (hostOverride: string | null = null): net.Socket | tls.TLSSocket => {
            if (hostOverride) {
                options.host = hostOverride;
            }
            if (options.secureEndpoint) {
                return tls.connect(options);
            } else {
                return net.connect(options);
            }
        };

        /**
         * Validate the given IP address against the private address whitelist and connect if it's allowed.
         * @returns A socket connected to the target IP address if it's allowed, otherwise an error is raised.
         */
        const validateIpAddress = (ip: string): net.Socket | tls.TLSSocket => {
            // Not a private IP address, allow the request
            if (!this.#isPrivateIp(ip)) {
                return connect(ip);
            }

            // Private IP address, check if it's allowed in the whitelist
            if (this.#isAllowedPrivateAddress(ip)) {
                if (this.logAllowed) {
                    console.info(color.green(LOG_HEADER), 'Allowed request to private IP address:', color.blue(ip));
                }

                return connect(ip);
            }

            return raiseError(`Blocked request to private IP address: ${ip}`, this.logBlocked);
        };

        /**
         * Resolve the given host to an IP address using DNS lookup.
         * @returns The resolved IP address for the given host, or an empty string if the host cannot be resolved.
         */
        const lookupHost = async (host: string): Promise<string> => {
            try {
                return (await dns.promises.lookup(host)).address;
            } catch {
                return '';
            }
        };

        const host = options.host;

        if (!host) {
            return raiseError('No host specified in request options', true);
        }

        const isIp = net.isIP(host) !== 0;

        if (isIp) {
            return validateIpAddress(host);
        } else {
            const address = await lookupHost(host);
            if (!address) {
                if (this.allowUnresolvedHosts) {
                    return connect();
                } else {
                    return raiseError(
                        `Unable to resolve host: ${host}. Set privateAddressWhitelist.allowUnresolvedHosts to true to bypass this check.`,
                        true,
                    );
                }
            }

            return validateIpAddress(address);
        }
    }
}

/**
 * Whether requests to untrusted URLs should follow the global agent chain instead of the strict agent:
 * either the private request filter is enabled (the global agents filter with the user's configured
 * whitelist), or a request proxy owns outbound routing and a direct connection would bypass it.
 */
let untrustedFilteringDelegated = false;

let strictAgent: PrivateRequestAgent | null = null;

/**
 * Get the agent to use for outbound requests to untrusted, user-supplied URLs (e.g. /api/search/visit).
 * Returns a strict agent that blocks all private addresses at connection time, including on redirect hops,
 * regardless of whether the private request filter is enabled. Returns undefined when the global agent
 * chain already handles these requests (private request filter enabled, or request proxy owns routing),
 * so the default agent selection applies.
 * @returns The agent to pass to the outbound request, or undefined.
 */
export function getUntrustedRequestAgent(): PrivateRequestAgent | undefined {
    if (untrustedFilteringDelegated) {
        return undefined;
    }
    strictAgent ??= new PrivateRequestAgent();
    return strictAgent;
}

/**
 * Initialize the private request filter by replacing the global HTTP and HTTPS agents with an instance of PrivateRequestAgent.
 */
export default function initPrivateRequestFilter(options: FilterOptions) {
    const { listen, enabled, requestProxyEnabled } = options;
    untrustedFilteringDelegated = !!enabled || !!requestProxyEnabled;

    if (!enabled) {
        if (listen) {
            console.warn();
            console.warn(
                color.yellow(
                    'Warning: listen is enabled but private request filter is disabled. This may expose your server to SSRF attacks.',
                ),
            );
            console.warn(
                color.blue(
                    'To enable, provide trusted addresses in privateAddressWhitelist.allowedRanges and set privateAddressWhitelist.enabled to true in config.yaml and restart the server.',
                ),
            );
        }
        return;
    }

    const agent = new PrivateRequestAgent(options);

    http.globalAgent = agent;
    https.globalAgent = agent;

    console.info();
    console.info(color.green(LOG_HEADER), 'Enabled');
    if (agent.privateAddressWhitelist.length > 0) {
        console.info(
            color.green(LOG_HEADER),
            'Allowed private addresses:',
            color.blue(agent.privateAddressWhitelist.join(', ')),
        );
    }
    console.info();
}
