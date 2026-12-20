import { z } from 'zod';

const key = z.string();
const id = z.string();
const label = z.string();
const activeOrNamed = z.looseObject({ key, id: id.nullish() });

export const secrets = {
    'POST /api/secrets/read': {},
    'POST /api/secrets/view': {},
    'POST /api/secrets/settings': {},
    'POST /api/secrets/write': { body: z.looseObject({ key, value: z.string(), label: label.nullish() }) },
    'POST /api/secrets/find': { body: activeOrNamed },
    'POST /api/secrets/delete': { body: activeOrNamed },
    'POST /api/secrets/rotate': { body: z.looseObject({ key, id }) },
    'POST /api/secrets/rename': { body: z.looseObject({ key, id, label }) },
};
