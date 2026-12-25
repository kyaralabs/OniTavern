import { mount } from 'svelte';
import { toast } from 'svelte-sonner';
import { api } from './api.ts';
import Login from './Login.svelte';
import Start from './Start.svelte';
import './app.css';

const target = document.getElementById('app');
if (!target) throw new Error('Missing app container');
const login = /^\/next\/login\/?$/i.test(location.pathname);
async function start(target: HTMLElement) {
    // An OpenRouter callback can arrive while signed out. Finish it only after returning to /next.
    if (login) {
        mount(Login, { target });
        return;
    }
    const url = new URL(location.href);
    const signingIn = url.searchParams.get('source') === 'openrouter';
    let signedIn = false;
    if (signingIn) {
        target.textContent = 'Finishing OpenRouter sign-in…';
        try {
            const { finishOpenRouter } = await import('./openrouter.ts');
            await finishOpenRouter(url);
            signedIn = true;
        } catch {
            // The connection screen can retry without replaying the authorization code.
        }
        target.textContent = '';
    }
    mount(Start, { target });
    if (signedIn) toast.success('OpenRouter key saved.');
    else if (signingIn) toast.error('Could not finish OpenRouter sign-in. Try again from AI.');
}

void start(target);

function offerReload(id: string, message: string) {
    toast.error(message, {
        id,
        description: 'Copy any unsaved text before reloading.',
        duration: Infinity,
        action: { label: 'Reload', onClick: () => location.reload() },
    });
}

// Keep the page and any unsaved text intact when an update replaces a lazy chunk.
window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    offerReload('preload-error', 'Part of the interface could not load.');
});

// Restoring a page from the back/forward cache skips the session check on GET /next.
window.addEventListener('pageshow', async (event) => {
    if (login || !event.persisted) return;
    try {
        await api('POST /api/ping', { query: { extend: '1' } });
        toast.dismiss('session-error');
    } catch (error) {
        const refused = error instanceof Error && (error.cause === 401 || error.cause === 403);
        offerReload('session-error', refused ? 'Your session has changed.' : 'Could not reconnect to the server.');
    }
});
