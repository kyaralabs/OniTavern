import fs from 'node:fs';
import path from 'node:path';
import mime from 'mime-types';
import { type Context, decodeParam, page, requestPath } from './routing.ts';
import { tryParse } from './util.ts';

const immutable = 'public, max-age=31536000, immutable';

// A git pull or rebuild must not put different bytes under an open tab's asset URLs.
export function webAssets(root: string) {
    const patterns = ['index.html', 'manifest.webmanifest', 'icon-*.png', 'assets/*'];
    const files = new Map<string, Buffer>();
    for (const name of fs.globSync(patterns, { cwd: root })) {
        const file = path.join(root, name);
        if (fs.lstatSync(file).isFile()) files.set(name.split(path.sep).join('/'), fs.readFileSync(file));
    }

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
                        '<p>Run <code>npm run build:web</code> in the OniTavern folder, then restart the server.</p>',
                    'text/html; charset=UTF-8',
                    503,
                );
            }
            return page(c, index, 'text/html; charset=UTF-8');
        },
        asset(c: Context) {
            const name = decodeParam(requestPath(c.env.incoming).slice('/_app/ui/'.length));
            const body = files.get(name);
            if (!body) return c.notFound();
            c.env.outgoing.setHeader('Cache-Control', name.startsWith('assets/') ? immutable : 'no-cache');
            return page(c, body, mime.contentType(path.extname(name)) || 'application/octet-stream');
        },
    };
}
