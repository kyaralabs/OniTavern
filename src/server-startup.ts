import https from 'node:https';
import http from 'node:http';
import fs from 'node:fs';
import { color, urlHostnameToIPv6, getHasIP } from './util.ts';
import type { CommandLineArguments } from './command-line.ts';
import { mount, type Router } from './routing.ts';

// Routers
import { router as usersPrivateRouter } from './endpoints/users-private.ts';
import { router as usersAdminRouter } from './endpoints/users-admin.ts';
import { router as imagesRouter } from './endpoints/images.ts';
import { router as quickRepliesRouter } from './endpoints/quick-replies.ts';
import { router as avatarsRouter } from './endpoints/avatars.ts';
import { router as themesRouter } from './endpoints/themes.ts';
import { router as openAiRouter } from './endpoints/openai.ts';
import { router as googleRouter } from './endpoints/google.ts';
import { router as anthropicRouter } from './endpoints/anthropic.ts';
import { router as presetsRouter } from './endpoints/presets.ts';
import { router as secretsRouter } from './endpoints/secrets.ts';
import { router as thumbnailRouter } from './endpoints/thumbnails.ts';
import { router as extensionsRouter } from './endpoints/extensions.ts';
import { router as assetsRouter } from './endpoints/assets.ts';
import { router as filesRouter } from './endpoints/files.ts';
import { router as charactersRouter } from './endpoints/characters.ts';
import { router as chatsRouter } from './endpoints/chats.ts';
import { router as groupsRouter } from './endpoints/groups.ts';
import { router as worldInfoRouter } from './endpoints/worldinfo.ts';
import { router as statsRouter } from './endpoints/stats.ts';
import { router as contentManagerRouter } from './endpoints/content-manager.ts';
import { router as settingsRouter } from './endpoints/settings.ts';
import { router as backgroundsRouter } from './endpoints/backgrounds.ts';
import { router as spritesRouter } from './endpoints/sprites.ts';
import { router as stableDiffusionRouter } from './endpoints/stable-diffusion.ts';
import { router as vectorsRouter } from './endpoints/vectors.ts';
import { router as searchRouter } from './endpoints/search.ts';
import { router as openRouterRouter } from './endpoints/openrouter.ts';
import { router as nanogptRouter } from './endpoints/nanogpt.ts';
import { router as chatCompletionsRouter } from './endpoints/backends/chat-completions.ts';
import { router as koboldRouter } from './endpoints/backends/kobold.ts';
import { router as ollamaRouter } from './endpoints/ollama.ts';
import { router as speechRouter } from './endpoints/speech.ts';
import { router as dataMaidRouter } from './endpoints/data-maid.ts';
import { router as backupsRouter } from './endpoints/backups.ts';
import { router as imageMetadataRouter } from './endpoints/image-metadata.ts';

export type ServerStartupResult = {
    v6Failed: boolean;
    v4Failed: boolean;
    useIPv6: boolean;
    useIPv4: boolean;
};

export function setupPrivateEndpoints(app: Router) {
    mount(app, '/api/users', usersPrivateRouter);
    mount(app, '/api/users', usersAdminRouter);
    mount(app, '/api/images', imagesRouter);
    mount(app, '/api/quick-replies', quickRepliesRouter);
    mount(app, '/api/avatars', avatarsRouter);
    mount(app, '/api/themes', themesRouter);
    mount(app, '/api/openai', openAiRouter);
    mount(app, '/api/google', googleRouter);
    mount(app, '/api/anthropic', anthropicRouter);
    mount(app, '/api/presets', presetsRouter);
    mount(app, '/api/secrets', secretsRouter);
    mount(app, '/thumbnail', thumbnailRouter);
    mount(app, '/api/extensions', extensionsRouter);
    mount(app, '/api/assets', assetsRouter);
    mount(app, '/api/files', filesRouter);
    mount(app, '/api/characters', charactersRouter);
    mount(app, '/api/chats', chatsRouter);
    mount(app, '/api/groups', groupsRouter);
    mount(app, '/api/worldinfo', worldInfoRouter);
    mount(app, '/api/stats', statsRouter);
    mount(app, '/api/backgrounds', backgroundsRouter);
    mount(app, '/api/sprites', spritesRouter);
    mount(app, '/api/content', contentManagerRouter);
    mount(app, '/api/settings', settingsRouter);
    mount(app, '/api/sd', stableDiffusionRouter);
    mount(app, '/api/vector', vectorsRouter);
    mount(app, '/api/search', searchRouter);
    mount(app, '/api/ollama', ollamaRouter);
    mount(app, '/api/openrouter', openRouterRouter);
    mount(app, '/api/nanogpt', nanogptRouter);
    mount(app, '/api/backends/kobold', koboldRouter);
    mount(app, '/api/backends/chat-completions', chatCompletionsRouter);
    mount(app, '/api/speech', speechRouter);
    mount(app, '/api/data-maid', dataMaidRouter);
    mount(app, '/api/backups', backupsRouter);
    mount(app, '/api/image-metadata', imageMetadataRouter);
}

/**
 * Utilities for starting the HTTP and HTTPS listeners.
 */
export class ServerStartup {
    readonly app: http.RequestListener;
    readonly cliArgs: CommandLineArguments;

    constructor(app: http.RequestListener, cliArgs: CommandLineArguments) {
        this.app = app;
        this.cliArgs = cliArgs;
    }

    #fatal(message: string): never {
        console.error(color.red(message));
        process.exit(1);
    }

    #isAddressInUseError(error: unknown) {
        return typeof error === 'object' && error !== null && 'code' in error && error.code === 'EADDRINUSE';
    }

    #sslOptions(): https.ServerOptions {
        if (!this.cliArgs.certPath) {
            this.#fatal('Error: SSL certificate path is required when using HTTPS. Check your config');
        }

        if (!this.cliArgs.keyPath) {
            this.#fatal('Error: SSL key path is required when using HTTPS. Check your config');
        }

        if (!fs.existsSync(this.cliArgs.certPath)) {
            this.#fatal('Error: SSL certificate path does not exist');
        }

        if (!fs.existsSync(this.cliArgs.keyPath)) {
            this.#fatal('Error: SSL key path does not exist');
        }

        return {
            cert: fs.readFileSync(this.cliArgs.certPath),
            key: fs.readFileSync(this.cliArgs.keyPath),
            passphrase: String(this.cliArgs.keyPassphrase ?? ''),
        };
    }

    /** Try each enabled family independently so one failed bind can leave the other available. */
    async #listen(ipVersion: 4 | 6) {
        let address: string | undefined;
        try {
            const url = ipVersion === 6 ? this.cliArgs.getIPv6ListenUrl() : this.cliArgs.getIPv4ListenUrl();
            const host = ipVersion === 6 ? urlHostnameToIPv6(url.hostname) : url.hostname;
            const port = Number(url.port || (this.cliArgs.ssl ? 443 : 80));
            address = `${host}:${port}`;
            const server = this.cliArgs.ssl
                ? https.createServer(this.#sslOptions(), this.app)
                : http.createServer(this.app);
            await new Promise<void>((resolve, reject) => {
                server.on('error', reject);
                server.on('listening', resolve);
                // Keep the IPv6 listener from also binding the IPv4 port.
                server.listen({ host, port, ipv6Only: true });
            });
        } catch (error) {
            console.error(`Warning: failed to start server on IPv${ipVersion}`);
            const occupied = this.#isAddressInUseError(error);
            if (occupied) {
                console.error(
                    `Address ${address} is already in use. Another SillyTavern instance may already be running. Stop the other process or change "port" in config.yaml.`,
                );
            } else {
                console.error(error);
            }
            return { occupied };
        }
    }

    async start(): Promise<ServerStartupResult> {
        let useIPv6 = this.cliArgs.enableIPv6 === true;
        let useIPv4 = this.cliArgs.enableIPv4 === true;

        if (this.cliArgs.enableIPv6 === 'auto' || this.cliArgs.enableIPv4 === 'auto') {
            const ipQuery = await getHasIP();
            const hasIPv6 = this.cliArgs.listen ? ipQuery.hasIPv6Any : ipQuery.hasIPv6Local;
            if (this.cliArgs.enableIPv6 === 'auto') {
                useIPv6 = hasIPv6;
            }
            if (hasIPv6) {
                if (useIPv6) {
                    console.log(color.green('IPv6 support detected'));
                } else {
                    console.log('IPv6 support detected (but disabled)');
                }
            }

            const hasIPv4 = this.cliArgs.listen ? ipQuery.hasIPv4Any : ipQuery.hasIPv4Local;
            if (this.cliArgs.enableIPv4 === 'auto') {
                useIPv4 = hasIPv4;
            }
            if (hasIPv4) {
                if (useIPv4) {
                    console.log(color.green('IPv4 support detected'));
                } else {
                    console.log('IPv4 support detected (but disabled)');
                }
            }

            if (this.cliArgs.enableIPv6 === 'auto' && this.cliArgs.enableIPv4 === 'auto') {
                if (!hasIPv6 && !hasIPv4) {
                    console.error('Both IPv6 and IPv4 are not detected');
                    process.exit(1);
                }
            }
        }

        if (!useIPv6 && !useIPv4) {
            console.error('Both IPv6 and IPv4 are disabled or not detected');
            process.exit(1);
        }

        const v6Failure = useIPv6 ? await this.#listen(6) : undefined;
        const v4Failure = useIPv4 ? await this.#listen(4) : undefined;

        if (v6Failure && !useIPv4) {
            if (v6Failure.occupied) {
                this.#fatal(
                    'Error: Startup aborted because IPv6 is the only enabled protocol and its listen port is already in use.',
                );
            }
            this.#fatal('Error: Failed to start server on IPv6 and IPv4 disabled');
        }

        if (v4Failure && !useIPv6) {
            if (v4Failure.occupied) {
                this.#fatal(
                    'Error: Startup aborted because IPv4 is the only enabled protocol and its listen port is already in use.',
                );
            }
            this.#fatal('Error: Failed to start server on IPv4 and IPv6 disabled');
        }

        if (v6Failure && v4Failure) {
            if (v6Failure.occupied && v4Failure.occupied) {
                this.#fatal(
                    'Error: Failed to start server because the configured IPv6 and IPv4 listen ports are already in use.',
                );
            }
            this.#fatal('Error: Failed to start server on both IPv6 and IPv4');
        }

        return { useIPv6, useIPv4, v6Failed: !!v6Failure, v4Failed: !!v4Failure };
    }
}
