import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mime from 'mime-types';
import vary from 'vary';
import { type LibBundle, libBundleEncoding } from './lib-bundle.ts';
import { type Context, decodeParam, page, requestPath } from './routing.ts';

const immutable = 'public, max-age=31536000, immutable';

// A relative import resolves against its parent module, so one versioned directory
// covers the whole graph. Keep the bytes we hashed: even a git pull while this
// process is serving requests must not put new code under yesterday's URL.
export function appAssets(root: string, bundle: LibBundle) {
    const files = new Map<string, Buffer>();
    const hash = createHash('sha256').update(bundle.hash);
    const patterns = [
        '{index,login}.html',
        'script.js',
        'style.css',
        '{scripts,lib,css,locales,webfonts}/**/*',
        'img/**/*',
        'favicon.ico',
        'sounds/*',
    ];
    const names = fs.globSync(patterns, { cwd: root, exclude: ['css/user.css', 'scripts/extensions/third-party/**'] });
    for (const name of names.sort()) {
        const file = path.join(root, name);
        if (!fs.lstatSync(file).isFile()) continue;
        const key = name.split(path.sep).join('/');
        const body = fs.readFileSync(file);
        files.set(key, body);
        hash.update(JSON.stringify([key, body.length])).update(body);
    }

    const version = hash.digest('hex').slice(0, 24);
    const prefix = '/_app/' + version + '/';
    function document(name: string) {
        const template = files.get(name);
        if (!template) throw new Error('Missing app page: ' + name);
        const body = Buffer.from(template.toString().replaceAll('__APP__/', prefix));
        files.delete(name);
        return (c: Context) => {
            c.env.outgoing.setHeader('Cache-Control', 'no-cache');
            return page(c, body, 'text/html; charset=UTF-8', 200, `W/"${version}-${name}"`);
        };
    }

    async function libraries(c: Context, cacheControl: string) {
        const { incoming, outgoing } = c.env;
        const encoding = libBundleEncoding(incoming);
        const { body, etag } = await bundle.get(encoding);
        outgoing.setHeader('Cache-Control', cacheControl);
        vary(outgoing, 'Accept-Encoding');
        if (encoding !== 'identity') outgoing.setHeader('Content-Encoding', encoding);
        return page(c, body, 'application/javascript; charset=utf-8', 200, etag);
    }

    return {
        index: document('index.html'),
        login: document('login.html'),
        lib: (c: Context) => libraries(c, 'public, max-age=0'),
        asset(c: Context) {
            const url = decodeParam(requestPath(c.env.incoming));
            if (!url.startsWith(prefix)) return c.notFound();
            const name = url.slice(prefix.length);
            if (name === 'lib.js') return libraries(c, immutable);
            const body = files.get(name);
            if (!body) return c.notFound();
            c.env.outgoing.setHeader('Cache-Control', immutable);
            return page(c, body, mime.contentType(path.extname(name)) || 'application/octet-stream');
        },
    };
}
