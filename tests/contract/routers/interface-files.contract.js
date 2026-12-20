import { describe, expect, test } from 'vitest';

import { GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

describe('the files that the interface keeps by name', () => {
    const servers = usePair({ userTemplate: GOLDEN });

    test('saving a MovingUI layout now answers like a missing route', async () => {
        const visitor = await servers.open();
        const { reference, candidate } = await visitor.send({ path: '/api/moving-ui/save', json: {} });
        expect(reference.description.status).toBe(400);
        expect(candidate.description.status).toBe(404);
        const missing = await visitor.send({ path: '/api/moving-ui/no-such-route', json: {} });
        expect(candidate.description).toEqual(missing.candidate.description);
    });

    // Each of these routers saves the body it gets in a file named after its `name`. `missing` is what deleting a
    // file that is not there answers.
    test.for([
        { router: 'themes', missing: 404 },
        { router: 'quick-replies', missing: 200 },
    ])('$router', async ({ router, missing }) => {
        const visitor = await servers.open();
        /** @type {(json: any, status: number, issue?: string) => Promise<any>} */
        const save = (json, status, issue) =>
            visitor.same(
                { path: `/api/${router}/save`, json, schemaIssue: issue && `POST /api/${router}/save ${issue}` },
                status,
            );

        await save({ name: 'Zoë ☂', a: [1, { b: null }], text: 'x'.repeat(5000) }, 200);
        await servers.pair.sameData();
        await save({ name: 'Zoë ☂', a: 2 }, 200);
        // A name that is no name of a file.
        await save({ name: '../up/..' }, 200);
        await save({ name: 'a/b:c*?"<>|' }, 200);
        await save({ name: 7 }, 200, 'body.name invalid_type');
        await save({ name: '' }, 400);
        await save([], 400, 'body invalid_type');
        await visitor.same(
            {
                path: `/api/${router}/save`,
                body: 'name=form&x[y]=1',
                headers: { 'content-type': 'application/x-www-form-urlencoded' },
            },
            200,
        );
        await visitor.same(
            {
                path: `/api/${router}/save`,
                body: 'x',
                schemaIssue: `POST /api/${router}/save body.name invalid_type`,
                headers: { 'content-type': 'text/plain' },
            },
            400,
        );
        await servers.pair.sameData();

        /** @type {(json: any, status: number, issue?: string) => Promise<any>} */
        const remove = (json, status, issue) =>
            visitor.same(
                { path: `/api/${router}/delete`, json, schemaIssue: issue && `POST /api/${router}/delete ${issue}` },
                status,
            );
        await remove({ name: 'Zoë ☂' }, 200);
        await remove({ name: 'Zoë ☂' }, missing);
        await remove({ name: '../up/..' }, 200);
        await remove({ name: 7 }, 200, 'body.name invalid_type');
        // A name that cannot be made a text.
        await remove({ name: { toString: 1 } }, 500, 'body.name invalid_type');
        await remove({ name: '' }, 400);
    });
});
