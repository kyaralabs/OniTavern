import { assets } from './assets.ts';
import { avatars } from './avatars.ts';
import { backgrounds } from './backgrounds.ts';
import { backups } from './backups.ts';
import { characters } from './characters.ts';
import { chats } from './chats.ts';
import { contentManager } from './content-manager.ts';
import { dataMaid } from './data-maid.ts';
import { extensions } from './extensions.ts';
import { files } from './files.ts';
import { groups } from './groups.ts';
import { imageMetadata } from './image-metadata.ts';
import { images } from './images.ts';
import { presets } from './presets.ts';
import { quickReplies } from './quick-replies.ts';
import { search } from './search.ts';
import { secrets } from './secrets.ts';
import { pages, resources } from './server.ts';
import { settings } from './settings.ts';
import { sprites } from './sprites.ts';
import { stats } from './stats.ts';
import { themes } from './themes.ts';
import { thumbnails } from './thumbnails.ts';
import { usersPrivate } from './users-private.ts';
import { usersPublic } from './users-public.ts';
import { worldinfo } from './worldinfo.ts';

export { pages, usersPublic };
export const privateRoutes = {
    ...assets,
    ...avatars,
    ...backgrounds,
    ...backups,
    ...characters,
    ...chats,
    ...contentManager,
    ...dataMaid,
    ...extensions,
    ...files,
    ...groups,
    ...imageMetadata,
    ...images,
    ...presets,
    ...quickReplies,
    ...search,
    ...secrets,
    ...resources,
    ...settings,
    ...sprites,
    ...stats,
    ...themes,
    ...thumbnails,
    ...usersPrivate,
    ...worldinfo,
};
