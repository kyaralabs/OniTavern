import { backups } from './backups.ts';
import { dataMaid } from './data-maid.ts';
import { extensions } from './extensions.ts';
import { presets } from './presets.ts';
import { quickReplies } from './quick-replies.ts';
import { search } from './search.ts';
import { secrets } from './secrets.ts';
import { pages, resources } from './server.ts';
import { settings } from './settings.ts';
import { stats } from './stats.ts';
import { themes } from './themes.ts';
import { usersAdmin } from './users-admin.ts';
import { usersPrivate } from './users-private.ts';
import { usersPublic } from './users-public.ts';

export const publicRoutes = { ...pages, ...usersPublic };
export const privateRoutes = {
    ...backups,
    ...dataMaid,
    ...extensions,
    ...presets,
    ...quickReplies,
    ...search,
    ...secrets,
    ...resources,
    ...settings,
    ...stats,
    ...themes,
    ...usersAdmin,
    ...usersPrivate,
};
