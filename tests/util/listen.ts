import { createServer } from 'node:http';
import bodyParser from 'body-parser';
import { createRouter, listener, nodeMiddleware, type Router, type Visitor } from '../../src/routing.ts';

/**
 * Serves a router on a free port of the loopback interface.
 */
export async function listen(router: Router, prefix = '/', user?: Visitor) {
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
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address() as import('node:net').AddressInfo;
    return {
        url: `http://127.0.0.1:${address.port}`,
        close: () =>
            new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
    };
}
