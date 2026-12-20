import fetch from 'node-fetch';
import { createRouter, getUser, sendJson, sendStatus } from '../routing.js';
import { getBody } from '../request-body.ts';
import { readSecret, SECRET_KEYS } from './secrets.ts';

export const router = createRouter();
const API_NANOGPT = 'https://nano-gpt.com/api';

/** Parses a numeric API value, returning 0 for missing or invalid values. */
function parseNumber(value: unknown): number {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
}

type UsageBucket = {
    used?: unknown;
    remaining?: unknown;
    percentUsed?: unknown;
    resetAt?: unknown;
};
type Subscription = {
    active?: boolean;
    state?: string;
    allowOverage?: unknown;
    period?: { currentPeriodEnd?: string };
    limits?: { weeklyInputTokens?: unknown; dailyInputTokens?: unknown; dailyImages?: unknown };
    weeklyInputTokens?: unknown;
    dailyInputTokens?: unknown;
    dailyImages?: unknown;
};

/** Normalizes a NanoGPT usage bucket. */
function normalizeUsage(value: unknown) {
    if (!value || typeof value !== 'object') {
        return null;
    }

    const usage = value as UsageBucket;
    return {
        used: parseNumber(usage.used),
        remaining: parseNumber(usage.remaining),
        percentUsed: parseNumber(usage.percentUsed),
        resetAt: parseNumber(usage.resetAt),
    };
}

function normalizeSubscription(subData: Subscription) {
    if (!subData.active) return null;
    return {
        active: true,
        state: String(subData.state || ''),
        allowOverage: Boolean(subData.allowOverage),
        period: {
            currentPeriodEnd: String(subData.period?.currentPeriodEnd || ''),
        },
        limits: {
            weeklyInputTokens: parseNumber(subData.limits?.weeklyInputTokens),
            dailyInputTokens: parseNumber(subData.limits?.dailyInputTokens),
            dailyImages: parseNumber(subData.limits?.dailyImages),
        },
        weekly_tokens: normalizeUsage(subData.weeklyInputTokens),
        daily_tokens: normalizeUsage(subData.dailyInputTokens),
        daily_images: normalizeUsage(subData.dailyImages),
    };
}

router.post('/credits', async (c) => {
    try {
        const key = readSecret(getUser(c).directories, SECRET_KEYS.NANOGPT);

        if (!key) {
            console.warn('NanoGPT API key not found');
            return sendStatus(c, 400);
        }

        const headers = {
            Accept: 'application/json',
            'x-api-key': key,
        };

        // Fetch both Pay-As-You-Go balance and subscription usage at the same time.
        const [balanceReq, subReq] = await Promise.allSettled([
            fetch(`${API_NANOGPT}/check-balance`, { method: 'POST', headers }),
            fetch(`${API_NANOGPT}/subscription/v1/usage`, { method: 'GET', headers }),
        ]);

        if (balanceReq.status !== 'fulfilled' || !balanceReq.value.ok) {
            console.warn(
                'NanoGPT balance request failed',
                balanceReq.status === 'fulfilled' ? balanceReq.value.statusText : balanceReq.reason,
            );
            return sendStatus(c, 500);
        }

        const balanceData = (await balanceReq.value.json()) as { usd_balance?: unknown; nano_balance?: unknown };

        const balance = {
            usd_balance: parseNumber(balanceData.usd_balance),
            nano_balance: parseNumber(balanceData.nano_balance),
        };

        if (subReq.status === 'fulfilled' && subReq.value.ok) {
            const subscription = normalizeSubscription((await subReq.value.json()) as Subscription);
            return sendJson(c, { ...balance, subscription });
        }
        if (subReq.status === 'fulfilled') {
            console.warn('NanoGPT subscription usage request failed', subReq.value.statusText);
        } else {
            console.warn('NanoGPT subscription usage request failed', subReq.reason);
        }

        return sendJson(c, { ...balance, subscription: null });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});

router.post('/models/providers', async (c) => {
    try {
        const { model } = getBody<'POST /api/nanogpt/models/providers'>(c);

        if (!model) {
            return sendJson(c, { supportsProviderSelection: false, providers: [] }, 400);
        }

        const encodedModel = encodeURIComponent(model);
        const response = await fetch(`${API_NANOGPT}/models/${encodedModel}/providers`, {
            method: 'GET',
            headers: {
                Accept: 'application/json',
            },
        });

        if (!response.ok) {
            return sendJson(c, { supportsProviderSelection: false, providers: [] });
        }

        const data = (await response.json()) as {
            supportsProviderSelection?: unknown;
            providers?: { available?: boolean; provider?: string }[];
        } | null;
        const providers = Array.isArray(data?.providers)
            ? data.providers
                  .filter((p) => p?.available !== false)
                  .map((p) => p.provider)
                  .filter(Boolean)
            : [];

        return sendJson(c, {
            supportsProviderSelection: Boolean(data?.supportsProviderSelection),
            providers,
        });
    } catch (error) {
        console.error(error);
        return sendStatus(c, 500);
    }
});
