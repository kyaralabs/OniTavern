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
