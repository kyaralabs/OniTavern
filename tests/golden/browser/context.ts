import { settingsSchema } from '../../../shared/contracts/settings.ts';
import { readSettings } from '#shared/settings.ts';
import { api } from '../../../web/src/api.ts';
import { fields, loadSolo } from '../../../web/src/solo.ts';
import { chatTarget } from '../../../web/src/chat.ts';

export async function context() {
    const target = chatTarget(location.hash.slice('#chat?'.length));
    if (!target?.avatar) throw new Error('Expected a character chat');
    const { avatar, file } = target;
    const [response, chat] = await Promise.all([
        api('POST /api/settings/get', {}),
        api('POST /api/chats/get', { body: { avatar_url: avatar, file_name: file } }),
    ]);
    if (!Array.isArray(chat) || !chat[0]?.chat_metadata) throw new Error('Missing chat header');
    const saved = settingsSchema.parse(readSettings(response).settings);
    const solo = await loadSolo(avatar, saved, fields(chat[0].chat_metadata));
    return { solo, saved, file, chat: chat.slice(1), worldNames: response.world_names };
}
