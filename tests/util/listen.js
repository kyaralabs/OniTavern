import { createServer } from 'node:http';
import bodyParser from 'body-parser';
import { createRouter, listener, nodeMiddleware } from '../../src/routing.ts';

/**
 * Serves a router on a free port of the loopback interface.
 * @param {import('../../src/routing.ts').Router} router
 * @param {string} [prefix]
 * @param {import('../../src/routing.ts').Visitor} [user]
 * @returns {Promise<{ url: string, close: () => Promise<void> }>} Its URL, and a function that stops it
 */
export async function listen(router, prefix = '/', user) {
    const app = createRouter();
    app.use(nodeMiddleware(bodyParser.json()));
    if (user) {
        app.use(async (c, next) => {
            c.env.incoming.user = user;
            await next();
        });
    }
    app.route(prefix, router);
    const server = createServer(listener(app)).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    return {
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
    };
}
