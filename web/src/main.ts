import { mount } from 'svelte';
import { toast } from 'svelte-sonner';
import { api } from './api.ts';
import App from './App.svelte';
import './app.css';

const target = document.getElementById('app');
if (!target) throw new Error('Missing app container');
mount(App, { target });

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
    if (!event.persisted) return;
    try {
        await api('POST /api/ping', { query: { extend: '1' } });
        toast.dismiss('session-error');
    } catch (error) {
        const refused = error instanceof Error && (error.cause === 401 || error.cause === 403);
        offerReload('session-error', refused ? 'Your session has changed.' : 'Could not reconnect to the server.');
    }
});
