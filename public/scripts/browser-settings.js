import { createSettingsWriter } from '#shared/settings-writer.js';
import { compressRequest, createWriteQueue } from '#shared/request-compression.js';

const writes = createWriteQueue();

export const settingsWriter = createSettingsWriter(localStorage, navigator.locks);
let replaced = false;
let pending = 0;

export function hasPendingSettings() {
    return pending > 0 && !replaced;
}

/**
 * @param {string} url
 * @param {RequestInit} request
 */
export async function writeSettings(url, request) {
    pending++;
    try {
        return await writes.run(async () => {
            // After a restore or reset this page still holds the old settings until it reloads.
            if (replaced) return null;
            const saving = url === '/api/settings/save';
            const result = await settingsWriter.write(async () =>
                fetch(url, saving ? await compressRequest(request) : request),
            );
            replaced = !saving && result.ok;
            return result;
        });
    } catch (error) {
        if (!settingsWriter.stale()) throw error;
        toastr.warning('Settings changed in another tab. Reload this page before saving settings.', '', {
            timeOut: 0,
            extendedTimeOut: 0,
            preventDuplicates: true,
        });
        return null;
    } finally {
        pending--;
    }
}

/** World Info and Quick Replies also refresh their lists from this response. */
export async function fetchSettings(headers) {
    const response = await fetch('/api/settings/get', {
        method: 'POST',
        headers,
        body: '{}',
        cache: 'no-cache',
    });
    return response.ok ? response.json() : null;
}
