import type { z } from 'zod';
import type { Context } from './routing.ts';
import type { privateRoutes, usersPublic } from './schemas/index.ts';
import type { usersAdmin } from './schemas/users-admin.ts';

type Routes = typeof privateRoutes & typeof usersPublic & typeof usersAdmin;
type BodyRoute = {
    [K in keyof Routes]: Routes[K] extends { body: z.ZodType } ? K : never;
}[keyof Routes];

/** checkRequests validates the original body before the handler runs. It does not replace it with parsed output. */
export function getBody<Route extends BodyRoute>(c: Context): z.input<Routes[Route]['body']> {
    return c.env.incoming.body as z.input<Routes[Route]['body']>;
}
