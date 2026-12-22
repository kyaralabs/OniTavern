import { expect, test, vi } from 'vitest';
import { api } from './api.ts';

test('cancelling one pending POST leaves the shared token usable and a refusal never replays the write', async () => {
    let issue!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
        issue = resolve;
    });
    const request = vi
        .fn<typeof window.fetch>()
        .mockReturnValueOnce(pending)
        .mockResolvedValueOnce(new Response('Forbidden', { status: 403 }))
        .mockResolvedValueOnce(Response.json({ token: 'disabled' }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', request);

    const controller = new AbortController();
    const cancelled = api('POST /api/ping', { signal: controller.signal });
    const active = api('POST /api/ping', {});
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    expect(request).toHaveBeenCalledTimes(1);
    issue(Response.json({ token: '1'.repeat(64) }));
    await expect(active).rejects.toMatchObject({ cause: 403 });
    expect(request).toHaveBeenCalledTimes(2);
    expect(new Headers(request.mock.calls[1][1]?.headers).get('X-CSRF-Token')).toBe('1'.repeat(64));

    await expect(api('POST /api/ping', {})).resolves.toBeUndefined();
    expect(new Headers(request.mock.calls[3][1]?.headers).get('X-CSRF-Token')).toBe('disabled');
});
