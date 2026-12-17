/**
 * Serves an Express app on a free port of the loopback interface.
 * @param {import('express').Express} app App to serve
 * @returns {Promise<{ url: string, close: () => Promise<void> }>} Its URL, and a function that stops it
 */
export async function listen(app) {
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    return {
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
    };
}
