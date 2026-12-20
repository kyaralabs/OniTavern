import { Buffer } from 'node:buffer';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch, { type Response as FetchResponse } from 'node-fetch';
import mime from 'mime-types';
import { type Context, createRouter, getUser, sendJson, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import { forwardFetchResponse } from '../util.ts';
import { readSecret, SECRET_KEYS } from './secrets.ts';

export const router = createRouter();

const baseUrl = 'https://api.elevenlabs.io/v1';

function elevenLabs(
    operation: string,
    request: (c: Context, apiKey: string) => Promise<FetchResponse> | null,
    format: 'json' | 'audio' = 'json',
) {
    return async (c: Context) => {
        try {
            const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.ELEVENLABS);
            if (!apiKey) {
                console.warn('ElevenLabs API key not found');
                return sendStatus(c, 400);
            }

            const response = await request(c, apiKey);
            if (!response) return sendStatus(c, 400);
            if (!response.ok) {
                const text = await response.text();
                console.warn(`ElevenLabs ${operation} failed: HTTP ${response.status} - ${text}`);
                return sendStatus(c, 500);
            }

            if (format === 'audio') {
                c.env.outgoing.setHeader('Content-Type', 'audio/mpeg');
                await forwardFetchResponse(response, c.env.outgoing);
                return RESPONSE_ALREADY_SENT;
            }

            return sendJson(c, await response.json());
        } catch (error) {
            console.error(error);
            return sendStatus(c, 500);
        }
    };
}

function getElevenLabs(operation: string, path: string) {
    return elevenLabs(operation, (_c, apiKey) => fetch(baseUrl + path, { headers: { 'xi-api-key': apiKey } }));
}

router.post('/elevenlabs/voices', getElevenLabs('voices fetch', '/voices'));
router.post('/elevenlabs/voice-settings', getElevenLabs('voice settings fetch', '/voices/settings/default'));

router.post(
    '/elevenlabs/synthesize',
    elevenLabs(
        'synthesis',
        (c, apiKey) => {
            const { voiceId, request } = getBody<'POST /api/speech/elevenlabs/synthesize'>(c);

            if (!voiceId || !request) {
                console.warn('ElevenLabs synthesis request missing voiceId or request body');
                return null;
            }

            console.debug('ElevenLabs TTS request:', request);

            return fetch(`${baseUrl}/text-to-speech/${voiceId}`, {
                method: 'POST',
                headers: {
                    'xi-api-key': apiKey,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(request),
            });
        },
        'audio',
    ),
);

router.post('/elevenlabs/history', getElevenLabs('history fetch', '/history'));

router.post(
    '/elevenlabs/history-audio',
    elevenLabs(
        'history audio fetch',
        (c, apiKey) => {
            const { historyItemId } = getBody<'POST /api/speech/elevenlabs/history-audio'>(c);
            if (!historyItemId) {
                console.warn('ElevenLabs history audio request missing historyItemId');
                return null;
            }

            console.debug('ElevenLabs history audio request for ID:', historyItemId);

            return fetch(`${baseUrl}/history/${historyItemId}/audio`, {
                headers: {
                    'xi-api-key': apiKey,
                },
            });
        },
        'audio',
    ),
);

router.post(
    '/elevenlabs/voices/add',
    elevenLabs('voice upload', (c, apiKey) => {
        const { name, description, labels, files } = getBody<'POST /api/speech/elevenlabs/voices/add'>(c);

        const formData = new FormData();
        formData.append('name', name || 'Custom Voice');
        formData.append('description', description || 'Uploaded via SillyTavern');
        formData.append('labels', labels || '');

        for (const fileData of files || []) {
            const [mimeType, base64Data] = /^data:(.+);base64,(.+)$/.exec(fileData)?.slice(1) || [];
            if (!mimeType || !base64Data) {
                console.warn('Invalid audio file data provided for ElevenLabs voice upload');
                continue;
            }
            const buffer = Buffer.from(base64Data, 'base64');
            formData.append(
                'files',
                new Blob([buffer], { type: mimeType }),
                `audio.${mime.extension(mimeType) || 'wav'}`,
            );
        }

        console.debug('ElevenLabs voice upload request:', { name, description, labels, files: files?.length || 0 });

        return fetch(`${baseUrl}/voices/add`, {
            method: 'POST',
            headers: {
                'xi-api-key': apiKey,
            },
            body: formData,
        });
    }),
);
