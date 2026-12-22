// Both interfaces replace the whole file. Remember only a counter in the
// browser, never a copy of the user's settings.
const key = 'settings-write';

/**
 * @param {Storage} storage
 * @param {LockManager | undefined} locks Web Locks are unavailable on plain HTTP outside localhost.
 */
export function createSettingsWriter(storage, locks) {
    /** @type {string | null | undefined} */
    let version;
    const current = () => storage.getItem(key);
    const stale = () => version !== undefined && version !== current();

    /**
     * @template T
     * @param {() => Promise<T>} task
     */
    function exclusive(task) {
        return locks ? locks.request(key, task) : task();
    }

    function advance() {
        const next = String(Number(current()) + 1);
        storage.setItem(key, next);
        version = next;
    }

    return {
        stale,
        /**
         * Only a full reload of the editable settings can establish a new baseline.
         * @template T
         * @param {() => Promise<T>} load
         */
        read(load) {
            return exclusive(async () => {
                const start = current();
                const result = await load();
                version = start;
                return result;
            });
        },
        /**
         * @template T
         * @param {() => Promise<T>} save
         */
        write(save) {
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
