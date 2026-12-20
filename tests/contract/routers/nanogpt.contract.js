import { describe, expect, test } from 'vitest';

import { provider } from '../util/outbound.js';
import { usePair } from '../util/pair.js';

describe('NanoGPT: the credits of an account and the providers of a model', () => {
    const servers = usePair();
    /** What both servers asked the provider, as lines. */
    const asked = async () =>
        (await servers.pair.sameOutbound()).map((request) => `${request.method} ${request.url} ${request.state}`);
    const credits = { path: '/api/nanogpt/credits', json: {} };
    const BALANCE = 'POST /api/check-balance';
    const USAGE = 'GET /api/subscription/v1/usage';
    const ASKED_BOTH = [
        'POST https://nano-gpt.com/api/check-balance answered',
        'GET https://nano-gpt.com/api/subscription/v1/usage answered',
    ];
    /** A visitor whose account has a NanoGPT key. */
    const withKey = async () => {
        const visitor = await servers.open();
        await visitor.same({ path: '/api/secrets/write', json: { key: 'api_key_nanogpt', value: 'secret key' } }, 200);
        return visitor;
    };
    const SUBSCRIPTION = {
        active: true,
        state: 'active',
        allowOverage: 1,
        period: { currentPeriodEnd: '2026-12-31T00:00:00Z', other: 'dropped' },
        limits: { weeklyInputTokens: '60000000', dailyInputTokens: 'lots', dailyImages: 100 },
        weeklyInputTokens: { used: 5, remaining: '10', percentUsed: 33.3, resetAt: 1767225600000, extra: true },
        dailyInputTokens: { used: '7', remaining: 8, percentUsed: '46.7', resetAt: '1767139200000' },
        dailyImages: { used: 2, remaining: 98, percentUsed: 2, resetAt: 1767139200001, extra: true },
        extra: 'dropped',
    };

    test('without a key, the credits are not asked for', async () => {
        const visitor = await servers.open();
        expect((await visitor.same(credits, 400)).text).toBe('Bad Request');
        expect(await asked()).toEqual([]);
    });

    test('the balance and the subscription, both asked at once', async () => {
        const visitor = await withKey();
        servers.pair.answerOutbound(
            provider({
                [BALANCE]: [200, { usd_balance: '12.5', nano_balance: 3, extra: 1 }],
                [USAGE]: [200, SUBSCRIPTION],
            }),
        );
        const answer = await visitor.same(credits, 200);
        expect(answer.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        expect(answer.json).toEqual({
            usd_balance: 12.5,
            nano_balance: 3,
            subscription: {
                active: true,
                state: 'active',
                allowOverage: true,
                period: { currentPeriodEnd: '2026-12-31T00:00:00Z' },
                limits: { weeklyInputTokens: 60000000, dailyInputTokens: 0, dailyImages: 100 },
                weekly_tokens: { used: 5, remaining: 10, percentUsed: 33.3, resetAt: 1767225600000 },
                daily_tokens: { used: 7, remaining: 8, percentUsed: 46.7, resetAt: 1767139200000 },
                daily_images: { used: 2, remaining: 98, percentUsed: 2, resetAt: 1767139200001 },
            },
        });
        const both = await servers.pair.sameOutbound();
        expect(both.map((request) => `${request.method} ${request.url} ${request.state}`)).toEqual(ASKED_BOTH);
        for (const request of both) {
            expect(request.headers).toMatchObject({ accept: 'application/json', 'x-api-key': 'secret key' });
        }

        // An empty subscription, and balances that are no numbers.
        servers.pair.answerOutbound(
            provider({ [BALANCE]: [200, { usd_balance: 'none' }], [USAGE]: [200, { active: true }] }),
        );
        expect((await visitor.same(credits, 200)).json).toEqual({
            usd_balance: 0,
            nano_balance: 0,
            subscription: {
                active: true,
                state: '',
                allowOverage: false,
                period: { currentPeriodEnd: '' },
                limits: { weeklyInputTokens: 0, dailyInputTokens: 0, dailyImages: 0 },
                weekly_tokens: null,
                daily_tokens: null,
                daily_images: null,
            },
        });
        expect(await asked()).toEqual(ASKED_BOTH);

        // Usage that is no bucket.
        const noBuckets = {
            ...SUBSCRIPTION,
            weeklyInputTokens: 'not a bucket',
            dailyInputTokens: 5,
            dailyImages: null,
        };
        servers.pair.answerOutbound(provider({ [BALANCE]: [200, {}], [USAGE]: [200, noBuckets] }));
        expect((await visitor.same(credits, 200)).json.subscription).toMatchObject({
            weekly_tokens: null,
            daily_tokens: null,
            daily_images: null,
        });
        expect(await asked()).toEqual(ASKED_BOTH);
    });

    test('the balance alone, when there is no subscription to tell', async () => {
        const visitor = await withKey();
        const balance = { usd_balance: 1, nano_balance: 2 };
        const alone = { usd_balance: 1, nano_balance: 2, subscription: null };

        servers.pair.answerOutbound(provider({ [BALANCE]: [200, balance], [USAGE]: [200, { active: false }] }));
        expect((await visitor.same(credits, 200)).json).toEqual(alone);
        servers.pair.answerOutbound(provider({ [BALANCE]: [200, balance], [USAGE]: [403, { error: 'No plan.' }] }));
        expect((await visitor.same(credits, 200)).json).toEqual(alone);
        servers.pair.answerOutbound(
            provider({ [BALANCE]: [200, balance], [USAGE]: (request, response) => void response.destroy() }),
        );
        expect((await visitor.same(credits, 200)).json).toEqual(alone);
        expect(await asked()).toEqual([
            ...ASKED_BOTH,
            ...ASKED_BOTH,
            ASKED_BOTH[0],
            ASKED_BOTH[1].replace('answered', 'dropped'),
        ]);

        // A subscription the server cannot read spoils the balance too.
        servers.pair.answerOutbound(
            provider({ [BALANCE]: [200, balance], [USAGE]: (request, response) => void response.end('<html>') }),
        );
        expect((await visitor.same(credits, 500)).text).toBe('Internal Server Error');
        expect(await asked()).toEqual(ASKED_BOTH);
    });

    test('without the balance, there are no credits', async () => {
        const visitor = await withKey();
        // Refused, cut, not JSON, and JSON that is no object.
        /** @type {(import('../util/outbound.js').OutboundAnswer | [number, unknown])[]} */
        const failures = [
            [401, { error: 'Bad key.' }],
            (request, response) => void response.destroy(),
            (request, response) => void response.end('<html>'),
            [200, null],
        ];
        for (const failure of failures) {
            servers.pair.answerOutbound(provider({ [USAGE]: [200, SUBSCRIPTION], [BALANCE]: failure }));
            expect((await visitor.same(credits, 500)).text).toBe('Internal Server Error');
            expect((await asked()).map((line) => line.split(' ').slice(0, 2).join(' '))).toEqual(
                ASKED_BOTH.map((line) => line.split(' ').slice(0, 2).join(' ')),
            );
        }
    });

    test('the providers of a model', async () => {
        const visitor = await servers.open();
        const providers = '/api/nanogpt/models/providers';
        const PATH = 'GET /api/models/openai%2Fgpt-5%20mini/providers';
        const model = 'openai/gpt-5 mini';
        const none = { supportsProviderSelection: false, providers: [] };

        servers.pair.answerOutbound(
            provider({
                [PATH]: [
                    200,
                    {
                        supportsProviderSelection: 'yes',
                        providers: [
                            { provider: 'openai', available: true },
                            { provider: 'azure', available: false },
                            { provider: 'groq' },
                            { provider: '' },
                            { available: true },
                        ],
                        extra: 1,
                    },
                ],
            }),
        );
        const answer = await visitor.same({ path: providers, json: { model } }, 200);
        expect(answer.json).toEqual({ supportsProviderSelection: true, providers: ['openai', 'groq'] });
        expect(answer.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        const [request] = await servers.pair.sameOutbound();
        expect(request).toMatchObject({
            method: 'GET',
            url: 'https://nano-gpt.com/api/models/openai%2Fgpt-5%20mini/providers',
            headers: { accept: 'application/json' },
            state: 'answered',
        });
        expect(request.headers['x-api-key']).toBeUndefined();

        // What the provider says without a list of providers.
        for (const [value, supportsProviderSelection] of [
            [{ supportsProviderSelection: true, providers: 'openai' }, true],
            [null, false],
            ['a text', false],
            [[], false],
        ]) {
            servers.pair.answerOutbound(provider({ [PATH]: [200, value] }));
            const expected = { supportsProviderSelection, providers: [] };
            expect((await visitor.same({ path: providers, json: { model } }, 200)).json).toEqual(expected);
        }
        servers.pair.answerOutbound(provider({ [PATH]: [404, { error: 'No model.' }] }));
        expect((await visitor.same({ path: providers, json: { model } }, 200)).json).toEqual(none);
        expect(await asked()).toHaveLength(5);

        servers.pair.answerOutbound(provider({ [PATH]: (asked, response) => void response.end('<html>') }));
        expect((await visitor.same({ path: providers, json: { model } }, 500)).text).toBe('Internal Server Error');
        servers.pair.answerOutbound(provider({ [PATH]: (asked, response) => void response.destroy() }));
        await visitor.same({ path: providers, json: { model } }, 500);
        // An empty place in the list of providers.
        servers.pair.answerOutbound(provider({ [PATH]: [200, { providers: [{ provider: 'openai' }, null] }] }));
        await visitor.same({ path: providers, json: { model } }, 500);
        expect(await asked()).toHaveLength(3);

        // A model that is no text is asked for as text.
        servers.pair.answerOutbound(
            provider({ 'GET /api/models/7/providers': [200, { providers: [{ provider: 'p' }] }] }),
        );
        expect((await visitor.same({ path: providers, json: { model: 7 } }, 200)).json).toEqual({
            supportsProviderSelection: false,
            providers: ['p'],
        });
        expect(await asked()).toEqual(['GET https://nano-gpt.com/api/models/7/providers answered']);

        for (const json of [{}, { model: '' }, { model: 0 }, { model: null }]) {
            const schemaIssue = json.model == null ? 'body.model (invalid type)' : undefined;
            const refused = await visitor.same({ path: providers, json, schemaIssue }, 400);
            expect(refused.json).toEqual(none);
            expect(refused.headers['content-type']).toEqual(['application/json; charset=utf-8']);
        }
        expect(await asked()).toEqual([]);
    });
});
