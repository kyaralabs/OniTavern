import fs from 'node:fs';
import path from 'node:path';
import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats } from '../journeys/journey-utils.ts';
import { expect, test } from '../util/e2e-fixtures.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { executeScript, openScriptChat, scriptHosts } from './vite-prompts.ts';

// This script writes a card. Restore the character folder along with the usual golden files.
test.use({ restoreBetweenTests: true });

const script = [
    '/char-create name=Finch description="A sailor" select=false | /setvar key=created',
    '/char-update char=Finch tags="Sea, Ships" | /char-data char=Finch field=tags | /setvar key=tags',
    '/tag-add name=Finch Crew | /setvar key=added',
    '/tag-add name=Finch golden',
    '/findchar tag=Crew tag=golden Finch | /setvar key=found',
    '/tag-remove name=Finch golden | /tag-list name=Finch | /setvar key=remaining',
    '/persona-update persona=Wren descriptionDepth=3 title=Officer',
    '/persona-set mode=lookup Wren',
    '/persona-lock true | /setvar key=locked',
    '/persona-data return=object | /setvar key=profile',
    '/pass Hello, {{user}}! | /setvar key=greeting',
    '/forcesave',
    '/go Harbour Watch | /setvar key=group',
    '/member-add Finch | /setvar key=added',
    '/member-up Finch',
    '/member-get field=avatar 1 | /setvar key=second',
    '/member-count | /setvar key=total',
].join(' || ');

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`characters, tags, personas and group members in one script (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, omitPreviewVariable);
        await openScriptChat(page, open);
        await executeScript(page, !open, script);
        const group = () => {
            const file = path.join(server.userDir, 'group chats', '1735689600001.jsonl');
            const header = JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0]);
            return chatRow.parse(header).chat_metadata?.variables;
        };
        await expect.poll(group).toHaveProperty('total');
        const { variables, persona } = chatRow.parse(readChats(server, 'Vela')[0].header).chat_metadata ?? {};
        expect(JSON.stringify({ variables, persona, group: group() }, null, 4) + '\n').toMatchSnapshot(
            'command-people.json',
        );
    });
}
