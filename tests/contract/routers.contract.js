/**
 * What the routes of each file do with requests that mean something: what they answer, and what they leave in the
 * data folder. `routes.contract.js` sends every route the same few requests; the cases here are written for one
 * file of routes, before the file moves from Express to Hono.
 */
import path from 'node:path';
import { describe, test } from 'vitest';

import { REPO_ROOT } from '../util/test-server.js';
import { usePair } from './util/pair.js';

const GOLDEN = path.join(REPO_ROOT, 'tests', 'fixtures', 'golden-data', 'default-user');

describe('the files that the interface keeps by name', () => {
    const servers = usePair({ userTemplate: GOLDEN });

    // Each of these routers saves the body it gets in a file named after its `name`. `missing` is what deleting a
    // file that is not there answers.
    test.for([{ router: 'moving-ui' }, { router: 'themes', missing: 404 }, { router: 'quick-replies', missing: 200 }])(
        '$router',
        async ({ router, missing }) => {
            const visitor = await servers.open();
            /** @type {(json: any, status: number) => Promise<any>} */
            const save = (json, status) => visitor.same({ path: `/api/${router}/save`, json }, status);

            await save({ name: 'Zoë ☂', a: [1, { b: null }], text: 'x'.repeat(5000) }, 200);
            await servers.pair.sameData();
            await save({ name: 'Zoë ☂', a: 2 }, 200);
            // A name that is no name of a file.
            await save({ name: '../up/..' }, 200);
            await save({ name: 'a/b:c*?"<>|' }, 200);
            await save({ name: 7 }, 200);
            await save({ name: '' }, 400);
            await save([], 400);
            await visitor.same(
                {
                    path: `/api/${router}/save`,
                    body: 'name=form&x[y]=1',
                    headers: { 'content-type': 'application/x-www-form-urlencoded' },
                },
                200,
            );
            await visitor.same(
                { path: `/api/${router}/save`, body: 'x', headers: { 'content-type': 'text/plain' } },
                400,
            );
            await servers.pair.sameData();

            if (missing) {
                /** @type {(json: any, status: number) => Promise<any>} */
                const remove = (json, status) => visitor.same({ path: `/api/${router}/delete`, json }, status);
                await remove({ name: 'Zoë ☂' }, 200);
                await remove({ name: 'Zoë ☂' }, missing);
                await remove({ name: '../up/..' }, 200);
                await remove({ name: 7 }, 200);
                // A name that cannot be made a text.
                await remove({ name: { toString: 1 } }, 500);
                await remove({ name: '' }, 400);
            }
        },
    );
});
