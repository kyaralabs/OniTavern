import { anthropic } from './anthropic.ts';
import { assets } from './assets.ts';
import { avatars } from './avatars.ts';
import { backgrounds } from './backgrounds.ts';
import { backups } from './backups.ts';
import { characters } from './characters.ts';
import { chatCompletions } from './chat-completions.ts';
import { chats } from './chats.ts';
import { contentManager } from './content-manager.ts';
import { dataMaid } from './data-maid.ts';
import { extensions } from './extensions.ts';
import { files } from './files.ts';
import { google } from './google.ts';
import { groups } from './groups.ts';
import { imageMetadata } from './image-metadata.ts';
import { images } from './images.ts';
import { kobold } from './kobold.ts';
import { nanogpt } from './nanogpt.ts';
import { ollama } from './ollama.ts';
import { openai } from './openai.ts';
import { openrouter } from './openrouter.ts';
import { presets } from './presets.ts';
import { quickReplies } from './quick-replies.ts';
import { search } from './search.ts';
import { secrets } from './secrets.ts';
import { pages, resources } from './server.ts';
import { settings } from './settings.ts';
import { speech } from './speech.ts';
import { sprites } from './sprites.ts';
import { stableDiffusion } from './stable-diffusion.ts';
import { stats } from './stats.ts';
import { themes } from './themes.ts';
import { thumbnails } from './thumbnails.ts';
import { usersPrivate } from './users-private.ts';
import { usersPublic } from './users-public.ts';
import { vectors } from './vectors.ts';
import { worldinfo } from './worldinfo.ts';

export { pages, usersPublic };
export const privateRoutes = {
    ...anthropic,
    ...assets,
    ...avatars,
    ...backgrounds,
    ...backups,
    ...characters,
    ...chatCompletions,
    ...chats,
    ...contentManager,
    ...dataMaid,
    ...extensions,
    ...files,
    ...google,
    ...groups,
    ...imageMetadata,
    ...images,
    ...kobold,
    ...nanogpt,
    ...ollama,
    ...openai,
    ...openrouter,
    ...presets,
    ...quickReplies,
    ...search,
    ...secrets,
    ...resources,
    ...settings,
    ...speech,
    ...sprites,
    ...stableDiffusion,
    ...stats,
    ...themes,
    ...thumbnails,
    ...usersPrivate,
    ...vectors,
    ...worldinfo,
};
