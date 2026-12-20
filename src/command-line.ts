import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import yargs from 'yargs/yargs';
import { hideBin } from 'yargs/helpers';
import envPaths from 'env-paths';
import { color, getConfigValue, stringToBool } from './util.ts';
import { initConfig } from './config-init.ts';

import type { ServerStartupResult } from './server-startup.js';

export type CommandLineArguments = ReturnType<typeof parseCommandLine>;

function getDefaultConfig(isGlobal: boolean) {
    const appPaths = envPaths('SillyTavern', { suffix: '' });
    const configPath = isGlobal ? path.join(appPaths.data, 'config.yaml') : './config.yaml';
    const dataPath = isGlobal ? path.join(appPaths.data, 'data') : './data';
    return Object.freeze({
        configPath,
        dataRoot: dataPath,
        port: 8000,
        listen: false,
        listenAddressIPv6: '[::]',
        listenAddressIPv4: '0.0.0.0',
        enableIPv4: true,
        enableIPv6: false,
        dnsPreferIPv6: false,
        // Seconds between heartbeat writes. Zero disables the file.
        heartbeatInterval: 0,
        browserLaunchEnabled: false,
        browserLaunchHostname: 'auto',
        // A negative override uses the server port.
        browserLaunchPort: -1,
        // Prefer a loopback address to localhost in auto mode.
        browserLaunchAvoidLocalhost: false,
        disableCsrf: false,
        ssl: false,
        certPath: 'certs/cert.pem',
        keyPath: 'certs/privkey.pem',
        keyPassphrase: '',
        whitelistMode: true,
        basicAuthMode: false,
        // Applies to both HTTP and HTTPS globally.
        enableKeepAlive: false,
        requestProxyEnabled: false,
        requestProxyUrl: '',
        requestProxyBypass: new Array<string | number>(),
    });
}

function protocolOption(
    protocol: 'ipv4' | 'ipv6',
    cliValue: string | null | undefined,
    fallback: boolean,
): boolean | 'auto' {
    const value =
        stringToBool(cliValue) ??
        stringToBool(getConfigValue<string | boolean>('protocol.' + protocol, fallback)) ??
        fallback;
    if (typeof value === 'boolean' || value === 'auto') return value;

    console.warn(
        color.red('`protocol: ' + protocol + '` option invalid'),
        '\n use:',
        [true, false, 'auto'],
        '\n setting to:',
        fallback,
    );
    return fallback;
}

/** Command-line options take precedence over values from the environment and config file. */
export function parseCommandLine(args: string[]) {
    const cliArguments = yargs(hideBin(args))
        .usage('Usage: <your-start-script> [options]\nOptions that are not provided will be filled with config values.')
        .option('global', {
            type: 'boolean',
            default: null,
            describe: 'Use global data and config paths instead of the server directory',
        })
        .option('configPath', {
            type: 'string',
            default: null,
            describe: 'Path to the config file (only for standalone mode)',
        })
        .option('enableIPv6', {
            type: 'string',
            default: null,
            describe: 'Enables IPv6 protocol',
        })
        .option('enableIPv4', {
            type: 'string',
            default: null,
            describe: 'Enables IPv4 protocol',
        })
        .option('port', {
            type: 'number',
            default: null,
            describe: 'Sets the server listening port',
        })
        .option('dnsPreferIPv6', {
            type: 'boolean',
            default: null,
            describe: "Prefers IPv6 for DNS\nYou should probably have the enabled if you're on an IPv6 only network",
        })
        .option('browserLaunchEnabled', {
            type: 'boolean',
            default: null,
            describe: 'Automatically launch SillyTavern in the browser',
        })
        .option('browserLaunchHostname', {
            type: 'string',
            default: null,
            describe:
                "Sets the browser launch hostname, best left on 'auto'.\nUse values like 'localhost', 'st.example.com'",
        })
        .option('browserLaunchPort', {
            type: 'number',
            default: null,
            describe:
                'Overrides the port for browser launch with open your browser with this port and ignore what port the server is running on. -1 is use server port',
        })
        .option('browserLaunchAvoidLocalhost', {
            type: 'boolean',
            default: null,
            describe:
                "Avoids using 'localhost' for browser launch in auto mode.\nUse if you don't have 'localhost' in your hosts file",
        })
        .option('listen', {
            type: 'boolean',
            default: null,
            describe: 'Whether to listen on all network interfaces',
        })
        .option('listenAddressIPv6', {
            type: 'string',
            default: null,
            describe: 'Specific IPv6 address to listen to',
        })
        .option('listenAddressIPv4', {
            type: 'string',
            default: null,
            describe: 'Specific IPv4 address to listen to',
        })
        .option('disableCsrf', {
            type: 'boolean',
            default: null,
            describe: 'Disables CSRF protection - NOT RECOMMENDED',
        })
        .option('ssl', {
            type: 'boolean',
            default: null,
            describe: 'Enables SSL',
        })
        .option('certPath', {
            type: 'string',
            default: null,
            describe: 'Path to SSL certificate file',
        })
        .option('keyPath', {
            type: 'string',
            default: null,
            describe: 'Path to SSL private key file',
        })
        .option('keyPassphrase', {
            type: 'string',
            default: null,
            describe: 'Passphrase for the SSL private key',
        })
        .option('whitelist', {
            type: 'boolean',
            default: null,
            describe: 'Enables whitelist mode',
        })
        .option('dataRoot', {
            type: 'string',
            default: null,
            describe: 'Root directory for data storage (only for standalone mode)',
        })
        .option('basicAuthMode', {
            type: 'boolean',
            default: null,
            describe: 'Enables basic authentication',
        })
        .option('enableKeepAlive', {
            type: 'boolean',
            default: null,
            describe: 'Enable HTTP/HTTPS keep-alive globally',
        })
        .option('requestProxyEnabled', {
            type: 'boolean',
            default: null,
            describe: 'Enables a use of proxy for outgoing requests',
        })
        .option('requestProxyUrl', {
            type: 'string',
            default: null,
            describe: 'Request proxy URL (HTTP or SOCKS protocols)',
        })
        .option('requestProxyBypass', {
            type: 'array',
            describe: 'Request proxy bypass list (space separated list of hosts)',
        })
        .option('heartbeatInterval', {
            type: 'number',
            default: null,
            describe: 'Interval in seconds to write a heartbeat file. 0 to disable.',
        })
        /* DEPRECATED options */
        .option('autorun', {
            type: 'boolean',
            default: null,
            describe: 'DEPRECATED: Use "browserLaunchEnabled" instead.',
        })
        .option('autorunHostname', {
            type: 'string',
            default: null,
            describe: 'DEPRECATED: Use "browserLaunchHostname" instead.',
        })
        .option('autorunPortOverride', {
            type: 'number',
            default: null,
            describe: 'DEPRECATED: Use "browserLaunchPort" instead.',
        })
        .option('avoidLocalhost', {
            type: 'boolean',
            default: null,
            describe: 'DEPRECATED: Use "browserLaunchAvoidLocalhost" instead.',
        })
        .parseSync();

    const isGlobal = cliArguments.global ?? false;
    const defaultConfig = getDefaultConfig(isGlobal);

    if (isGlobal && cliArguments.configPath) {
        console.warn(color.yellow('Warning: "--configPath" argument is ignored in global mode'));
    }

    if (isGlobal && cliArguments.dataRoot) {
        console.warn(color.yellow('Warning: "--dataRoot" argument is ignored in global mode'));
    }

    const configPath = isGlobal ? defaultConfig.configPath : (cliArguments.configPath ?? defaultConfig.configPath);
    if (isGlobal && !fs.existsSync(path.dirname(configPath))) {
        fs.mkdirSync(path.dirname(configPath), { recursive: true });
    }
    initConfig(configPath);

    const dataRoot = isGlobal
        ? defaultConfig.dataRoot
        : (cliArguments.dataRoot ?? getConfigValue('dataRoot', defaultConfig.dataRoot));
    try {
        if (!fs.existsSync(dataRoot)) {
            fs.mkdirSync(dataRoot, { recursive: true });
        }
    } catch (err) {
        console.warn(
            color.yellow(
                `Warning: Failed to create data root directory at ${dataRoot}. Please make sure the path is correct and writable.`,
            ),
            err,
        );
    }

    const enableIPv6 = protocolOption('ipv6', cliArguments.enableIPv6, defaultConfig.enableIPv6);
    const enableIPv4 = protocolOption('ipv4', cliArguments.enableIPv4, defaultConfig.enableIPv4);
    return {
        configPath,
        dataRoot,
        port: cliArguments.port ?? getConfigValue('port', defaultConfig.port, 'number'),
        listen: cliArguments.listen ?? getConfigValue('listen', defaultConfig.listen, 'boolean'),
        listenAddressIPv6:
            cliArguments.listenAddressIPv6 ?? getConfigValue('listenAddress.ipv6', defaultConfig.listenAddressIPv6),
        listenAddressIPv4:
            cliArguments.listenAddressIPv4 ?? getConfigValue('listenAddress.ipv4', defaultConfig.listenAddressIPv4),
        enableIPv4,
        enableIPv6,
        dnsPreferIPv6:
            cliArguments.dnsPreferIPv6 ?? getConfigValue('dnsPreferIPv6', defaultConfig.dnsPreferIPv6, 'boolean'),
        heartbeatInterval:
            cliArguments.heartbeatInterval ??
            getConfigValue('heartbeatInterval', defaultConfig.heartbeatInterval, 'number'),
        browserLaunchEnabled:
            cliArguments.browserLaunchEnabled ??
            cliArguments.autorun ??
            getConfigValue('browserLaunch.enabled', defaultConfig.browserLaunchEnabled, 'boolean'),
        browserLaunchHostname:
            cliArguments.browserLaunchHostname ??
            cliArguments.autorunHostname ??
            getConfigValue('browserLaunch.hostname', defaultConfig.browserLaunchHostname),
        browserLaunchPort:
            cliArguments.browserLaunchPort ??
            cliArguments.autorunPortOverride ??
            getConfigValue('browserLaunch.port', defaultConfig.browserLaunchPort, 'number'),
        browserLaunchAvoidLocalhost:
            cliArguments.browserLaunchAvoidLocalhost ??
            cliArguments.avoidLocalhost ??
            getConfigValue('browserLaunch.avoidLocalhost', defaultConfig.browserLaunchAvoidLocalhost, 'boolean'),
        disableCsrf:
            cliArguments.disableCsrf ?? getConfigValue('disableCsrfProtection', defaultConfig.disableCsrf, 'boolean'),
        ssl: cliArguments.ssl ?? getConfigValue('ssl.enabled', defaultConfig.ssl, 'boolean'),
        certPath: cliArguments.certPath ?? getConfigValue('ssl.certPath', defaultConfig.certPath),
        keyPath: cliArguments.keyPath ?? getConfigValue('ssl.keyPath', defaultConfig.keyPath),
        keyPassphrase: cliArguments.keyPassphrase ?? getConfigValue('ssl.keyPassphrase', defaultConfig.keyPassphrase),
        whitelistMode:
            cliArguments.whitelist ?? getConfigValue('whitelistMode', defaultConfig.whitelistMode, 'boolean'),
        basicAuthMode:
            cliArguments.basicAuthMode ?? getConfigValue('basicAuthMode', defaultConfig.basicAuthMode, 'boolean'),
        enableKeepAlive:
            cliArguments.enableKeepAlive ?? getConfigValue('enableKeepAlive', defaultConfig.enableKeepAlive, 'boolean'),
        requestProxyEnabled:
            cliArguments.requestProxyEnabled ??
            getConfigValue('requestProxy.enabled', defaultConfig.requestProxyEnabled, 'boolean'),
        requestProxyUrl:
            cliArguments.requestProxyUrl ?? getConfigValue('requestProxy.url', defaultConfig.requestProxyUrl),
        requestProxyBypass:
            cliArguments.requestProxyBypass ?? getConfigValue('requestProxy.bypass', defaultConfig.requestProxyBypass),
        getIPv4ListenUrl(): URL {
            const host = this.listen ? this.listenAddressIPv4 : '127.0.0.1';
            if (!net.isIPv4(host)) throw new TypeError('Invalid IPv4 listen address');
            return new URL(`${this.ssl ? 'https' : 'http'}://${host}:${this.port}`);
        },
        getIPv6ListenUrl(): URL {
            const address = this.listen ? this.listenAddressIPv6 : '::1';
            // IP validation expects a bare address, while URLs require brackets.
            const host =
                typeof address === 'string' && address.startsWith('[') && address.endsWith(']')
                    ? address.slice(1, -1)
                    : address;
            if (!net.isIPv6(host)) throw new TypeError('Invalid IPv6 listen address');
            return new URL(`${this.ssl ? 'https' : 'http'}://[${host}]:${this.port}`);
        },
        async getBrowserLaunchHostname(result: ServerStartupResult): Promise<string> {
            if (this.browserLaunchHostname !== 'auto') return this.browserLaunchHostname;
            const ipv6 = result.useIPv6 && !result.v6Failed;
            const ipv4 = result.useIPv4 && !result.v4Failed;
            if (ipv6 && ipv4 && !this.browserLaunchAvoidLocalhost) return 'localhost';
            if (ipv6) return '[::1]';
            if (ipv4) return '127.0.0.1';
            return this.browserLaunchHostname;
        },
        getBrowserLaunchUrl(hostname: string): URL {
            const browserLaunchPort = this.browserLaunchPort >= 0 ? this.browserLaunchPort : this.port;
            return new URL((this.ssl ? 'https://' : 'http://') + hostname + ':' + browserLaunchPort);
        },
    };
}
