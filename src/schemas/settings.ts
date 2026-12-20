import { z } from 'zod';
import { fields } from './fields.ts';

const snapshot = fields({ name: z.string() });

export const settings = {
    'POST /api/settings/get': {},
    'POST /api/settings/save': { body: z.looseObject({}) },
    'POST /api/settings/get-snapshots': {},
    'POST /api/settings/make-snapshot': {},
    'POST /api/settings/load-snapshot': { body: snapshot },
    'POST /api/settings/restore-snapshot': { body: snapshot },
};
