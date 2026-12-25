import { chatRow } from '../../shared/contracts/responses.ts';
import { readChats } from '../journeys/journey-utils.ts';
import { test, expect } from '../util/e2e-fixtures.ts';
import { MockServer } from '../util/mock-server.ts';
import { omitPreviewVariable, restoreGoldenData } from './golden-utils.ts';
import { executeScript, openScriptChat, scriptHosts } from './vite-prompts.ts';

const script = [
    '/api | /setvar key=source',
    '/preset | /setvar key=preset',
    '/proxy | /setvar key=proxy',
    '/server api=vertexai | /setvar key=region',
    '/model quiet=true scout | /setvar key=model',
    '/setvar key=macro {{model}}',
    '/ppp single | /setvar key=post',
    '/api-params include_body="temperature: 0.3" | /setvar key=parameters',
    '/profile-create Lookout | /setvar key=created',
    '/profile-list | /setvar key=profiles',
    '/model quiet=true other',
    '/additional-parameters force=true',
    '/ppp none',
    '/profile-genstream profile=Lookout length=32 system="Scout ahead" onComplete={: /setvar key=finished yes :} Where? | /setvar key=reply',
    '/model | /setvar key=unchanged',
    '/profile timeout=0 Lookout | /setvar key=selected',
    '/model | /setvar key=restored',
].join(' || ');

for (const [mode, open] of Object.entries(scriptHosts)) {
    test(`connection commands and an independent profile stream (${mode})`, async ({ page, server, mock }) => {
        restoreGoldenData(server.dataRoot, mock.url, omitPreviewVariable);
        await openScriptChat(page, open);
        mock.chatHandler = (_, res) => {
            const stream = MockServer.startStream(res);
            stream.send('East.');
            stream.end();
        };
        await executeScript(page, !open, script);
        const saved = () => chatRow.parse(readChats(server, 'Vela')[0].header).chat_metadata?.variables;
        await expect.poll(saved).toHaveProperty('restored');
        const result = { variables: saved(), requests: mock.generations.map((request) => request.body) };
        expect(JSON.stringify(result, null, 4) + '\n').toMatchSnapshot('command-connection.json');
    });
}
