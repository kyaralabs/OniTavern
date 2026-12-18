import fetch from 'node-fetch';

import { createRouter, getBody, getUser, send, sendStatus } from '../routing.js';
import { readSecret, SECRET_KEYS } from './secrets.js';

export const router = createRouter();

router.post('/generate-voice', async (c) => {
    try {
        const body = getBody(c);
        let provider_endpoint = body.provider_endpoint;
        if (!provider_endpoint) {
            console.warn('Volcengine endpoint not set, use default endpoint instead');
            provider_endpoint = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional';
        }

        const appId = readSecret(getUser(c).directories, SECRET_KEYS.VOLCENGINE_APP_ID);
        const accessKey = readSecret(getUser(c).directories, SECRET_KEYS.VOLCENGINE_ACCESS_KEY);

        if (!appId || !accessKey) {
            console.warn('Volcengine generate-voice request missing required parameters appId or accessKey');
            return sendStatus(c, 403);
        }

        const resourceId = body.resource_id;
        const text = body.text;
        const voice_speaker = body.voice_speaker;

        if (!resourceId || !text || !voice_speaker) {
            console.warn(
                'Volcengine generate-voice request missing required parameters resourceId or text or voice_speaker',
            );
            return sendStatus(c, 400);
        }

        const response = await fetch(provider_endpoint, {
            method: 'POST',
            headers: {
                'X-Api-App-Id': appId || '',
                'X-Api-Access-Key': accessKey || '',
                'X-Api-Resource-Id': resourceId || '',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                req_params: {
                    text: text,
                    speaker: voice_speaker,
                    audio_params: {
                        format: 'mp3',
                        speech_rate: Number.parseInt(body.speed || '0'),
                    },
                    additions: JSON.stringify({
                        mute_cut_threshold: '400',
                        mute_cut_remain_ms: '1',
                        explicit_language: 'crosslingual',
                        enable_language_detector: true,
                        disable_markdown_filter: true,
                        cache_config: {
                            use_cache: true,
                            text_type: 1,
                        },
                    }),
                },
            }),
        });

        if (!response.ok) {
            const logid = response.headers.get('X-Tt-Logid') || '';
            console.warn('Volcengine Request failed', response.status, response.statusText, logid);
            c.header('X-Tt-Logid', logid);
            return send(c, `TTS Generation Failed: ${response.statusText}`, 500);
        }
        const decoder = new TextDecoder();

        const result = await new Promise((resolve, reject) => {
            let audioChunks_ = [];
            let buffer = '';
            if (!response.body) {
                reject(new Error('Response body is null'));
                return;
            }
            response.body.on('data', (chunk) => {
                buffer += decoder.decode(chunk, { stream: true });

                const lines = buffer.split('\n');
                buffer = lines.pop() || '';

                for (const line of lines) {
                    if (!line.trim()) continue;

                    try {
                        const { data, code, message } = JSON.parse(line);
                        if (code !== 0 && code !== 20000000) {
                            reject(`Volcengine TTS stream line code ${code}, ${message}`);
                            return;
                        }
                        if (data) {
                            const audioData = Buffer.from(data, 'base64');
                            audioChunks_.push(audioData);
                        }
                    } catch (e) {
                        console.error('Error parsing Volcengine TTS stream line:', e);
                    }
                }
            });

            response.body.on('end', () => {
                if (buffer.trim()) {
                    try {
                        const { code, data, message } = JSON.parse(buffer);
                        if (code !== 0 && code !== 20000000) {
                            reject(`Volcengine TTS stream line code ${code}, ${message}`);
                            return;
                        }
                        if (data) {
                            const audioData = Buffer.from(data, 'base64');
                            audioChunks_.push(audioData);
                        }
                    } catch (e) {
                        reject(`Error parsing final Volcengine TTS stream line: ${e}`);
                    }
                }
                resolve(audioChunks_);
            });

            response.body.on('error', (error) => {
                reject(`Error reading Volcengine TTS stream: ${error}`);
            });
        });

        const finalAudioData = Buffer.concat(result);

        return c.body(finalAudioData, 200, { 'Content-Type': 'audio/mpeg' });
    } catch (error) {
        console.error('Volcengine generate-voice fetch failed', error);
        return send(c, `TTS Generation Failed: ${error}`, 500);
    }
});
