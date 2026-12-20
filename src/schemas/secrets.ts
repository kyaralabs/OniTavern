import { z } from 'zod';
import { fields } from './fields.ts';

const key = z.string();
const id = z.string();
const label = z.string();
const activeOrNamed = fields({ key, id: id.optional() });

export const secrets = {
    'POST /api/secrets/read': {},
    'POST /api/secrets/view': {},
    'POST /api/secrets/settings': {},
    'POST /api/secrets/write': { body: fields({ key, value: z.string(), label: label.optional() }) },
    'POST /api/secrets/find': { body: activeOrNamed },
    'POST /api/secrets/delete': { body: activeOrNamed },
    'POST /api/secrets/rotate': { body: fields({ key, id }) },
    'POST /api/secrets/rename': { body: fields({ key, id, label }) },
};
