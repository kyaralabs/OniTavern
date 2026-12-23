import { api, exchangeOpenRouterCode } from './api.ts';
import { fields, string } from './fields.ts';

const signIn = 'openrouter-sign-in';

function base64url(bytes: Uint8Array | number[]) {
    return btoa(String.fromCharCode(...bytes))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replace(/=+$/, '');
}

export async function authorizeOpenRouter() {
    // Use the same library as the current page. SubtleCrypto is unavailable on LAN HTTP origins.
    const { sha256 } = await import('js-sha256');
    const { handle } = await api('GET /api/users/me', {});
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const url = new URL('https://openrouter.ai/auth');
    url.searchParams.set('callback_url', new URL('/next/callback/openrouter', location.origin).href);
    url.searchParams.set('code_challenge', base64url(sha256.array(verifier)));
    url.searchParams.set('code_challenge_method', 'S256');
    sessionStorage.setItem(signIn, JSON.stringify({ verifier, handle, hash: location.hash }));
    location.assign(url);
}

export async function finishOpenRouter(url: URL) {
    const code = new URLSearchParams(url.searchParams.get('query') ?? '').get('code');
    url.searchParams.delete('source');
    url.searchParams.delete('query');
    // Consume a callback once, even if authorization was cancelled or the exchange fails.
    history.replaceState(null, '', url);
    const saved = sessionStorage.getItem(signIn);
    sessionStorage.removeItem(signIn);
    const state = fields(JSON.parse(saved ?? 'null'));
    const verifier = string(state.verifier);
    if (!verifier) throw new Error('Missing sign-in details.');
    const { handle } = await api('GET /api/users/me', {});
    if (handle !== state.handle) throw new Error('Account changed.');
    url.hash = string(state.hash);
    history.replaceState(null, '', url);
    if (!code) throw new Error('OpenRouter sign-in cancelled.');
    const value = await exchangeOpenRouterCode(code, verifier);
    await api('POST /api/secrets/write', {
        body: { key: 'api_key_openrouter', value, label: new Date().toLocaleString() },
    });
}
