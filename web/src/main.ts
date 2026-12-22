import { mount } from 'svelte';
import { toast } from 'svelte-sonner';
import App from './App.svelte';
import './app.css';

const target = document.getElementById('app');
if (!target) throw new Error('Missing app container');
mount(App, { target });

// Keep the page and any unsaved text intact when an update replaces a lazy chunk.
window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault();
    toast.error('Part of the interface could not load.', {
        id: 'preload-error',
        description: 'Copy any unsaved text before reloading.',
        duration: Infinity,
        action: { label: 'Reload', onClick: () => location.reload() },
    });
});
