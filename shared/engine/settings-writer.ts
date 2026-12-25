// Each save replaces the whole file. Remember only a counter in the
// browser, never a copy of the user's settings.
const key = 'settings-write';

/** @param locks Web Locks are unavailable on plain HTTP outside localhost. */
export function createSettingsWriter(storage: Storage, locks: LockManager | undefined) {
    let version: string | null | undefined;
    const current = () => storage.getItem(key);
    const stale = () => version !== undefined && version !== current();

    function exclusive<T>(task: () => Promise<T>) {
        return locks ? locks.request(key, task) : task();
    }

    function advance() {
        const next = String(Number(current()) + 1);
        storage.setItem(key, next);
        version = next;
    }

    return {
        stale,
        /** Only a full reload of the editable settings can establish a new baseline. */
        read<T>(load: () => Promise<T>) {
            return exclusive(async () => {
                const start = current();
                const result = await load();
                version = start;
                return result;
            });
        },

        write<T>(save: () => Promise<T>) {
            return exclusive(async () => {
                if (version === undefined || stale()) throw new Error('Reload settings before saving.');
                // Invalidate older tabs even if the response is lost. Without Web Locks,
                // also invalidate tabs that loaded during the request.
                advance();
                try {
                    return await save();
                } finally {
                    if (!locks && !stale()) advance();
                }
            });
        },
    };
}
