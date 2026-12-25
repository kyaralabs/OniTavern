import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import mime from 'mime-types';
import vary from 'vary';
import { type LibBundle, libBundleEncoding } from './lib-bundle.ts';
import { type Context, decodeParam, page, requestPath } from './routing.ts';
import { tryParse } from './util.ts';

const immutable = 'public, max-age=31536000, immutable';

// A git pull or rebuild must not put different bytes under an open tab's asset URLs.
function snapshot(root: string, patterns: string[], exclude?: string[]) {
    const files = new Map<string, Buffer>();
    for (const name of fs.globSync(patterns, { cwd: root, exclude }).sort()) {
        const file = path.join(root, name);
        if (fs.lstatSync(file).isFile()) files.set(name.split(path.sep).join('/'), fs.readFileSync(file));
    }
    return files;
}

function serveAsset(c: Context, name: string, body: Buffer | undefined, cacheControl: string) {
    if (!body) return c.notFound();
    c.env.outgoing.setHeader('Cache-Control', cacheControl);
    return page(c, body, mime.contentType(path.extname(name)) || 'application/octet-stream');
}

// Vite fingerprints the files in assets/ but copies the manifest and icons as-is.
export function webAssets(root: string) {
    const files = snapshot(root, ['index.html', 'manifest.webmanifest', 'icon-*.png', 'assets/*']);
    // A failed rebuild can leave the /next bundle, which cannot sign in at /login.
    const manifest = tryParse<{ start_url: string }>(files.get('manifest.webmanifest'));
    const index = manifest?.start_url === '/' ? files.get('index.html') : undefined;
    files.delete('index.html');

    return {
        index(c: Context) {
            c.env.outgoing.setHeader('Cache-Control', 'no-cache');
            if (!index) {
                return page(
                    c,
                    '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">' +
                        '<title>Build OniTavern</title><h1>Build the web interface</h1>' +
                        '<p>Run <code>npm run build:web</code> in the OniTavern folder, then restart the server.</p>' +
                        '<a href="/old">Open the old interface</a>',
                    'text/html; charset=UTF-8',
                    503,
                );
            }
            return page(c, index, 'text/html; charset=UTF-8');
        },
        asset(c: Context) {
            const name = decodeParam(requestPath(c.env.incoming).slice('/_app/ui/'.length));
            return serveAsset(c, name, files.get(name), name.startsWith('assets/') ? immutable : 'no-cache');
        },
    };
}

// A relative import resolves against its parent module, so one versioned directory
// covers the whole graph.
export function appAssets(root: string, bundle: LibBundle) {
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
    const files = snapshot(path.join(root, 'public'), patterns, ['css/user.css', 'scripts/extensions/third-party/**']);
    // The import map pins shared modules to the same snapshot as the page that uses them.
    for (const [key, body] of snapshot(root, ['shared/engine/**/*.js'])) files.set(key, body);
    for (const [key, body] of files) {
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
            return serveAsset(c, name, files.get(name), immutable);
        },
    };
}
