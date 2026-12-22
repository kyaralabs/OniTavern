import { build } from 'vite';

// Each worker's server takes its own snapshot of the same production build at startup.
export default async function buildWeb() {
    await build({ root: 'web', logLevel: 'warn' });
}
