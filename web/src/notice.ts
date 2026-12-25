import { toast } from 'svelte-sonner';

// A chat can prepare the same prompt many times. Explain each limitation once per page load.
const shown = new Set<string>();

export function noticeOnce(message: string) {
    if (shown.has(message)) return;
    shown.add(message);
    toast.info(message);
}
