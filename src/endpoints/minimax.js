import fetch from 'node-fetch';
import { readSecret, SECRET_KEYS } from './secrets.js';
import { createRouter, getBody, getUser, sendJson } from '../routing.js';

export const router = createRouter();

// Audio format MIME type mapping
const getAudioMimeType = (format) => {
    const mimeTypes = {
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        pcm: 'audio/pcm',
        flac: 'audio/flac',
        aac: 'audio/aac',
    };
    return mimeTypes[format] || 'audio/mpeg';
};

router.post('/generate-voice', async (c) => {
    try {
        const {
            text,
            voiceId,
            apiHost = 'https://api.minimax.io',
            model = 'speech-02-hd',
            speed = 1.0,
            volume = 1.0,
            pitch = 1.0,
            audioSampleRate = 32000,
            bitrate = 128000,
            format = 'mp3',
            language,
        } = getBody(c);

        const apiKey = readSecret(getUser(c).directories, SECRET_KEYS.MINIMAX);

        // Validate required parameters
        if (!text || !voiceId || !apiKey) {
            console.warn('MiniMax TTS: Missing required parameters');
            return sendJson(c, { error: 'Missing required parameters: text, voiceId, and apiKey are required' }, 400);
        }

        const requestBody = {
            model: model,
            text: text,
            stream: false,
            voice_setting: {
                voice_id: voiceId,
                speed: Number(speed),
                vol: Number(volume),
                pitch: Number(pitch),
            },
            audio_setting: {
                sample_rate: Number(audioSampleRate),
                bitrate: Number(bitrate),
                format: format,
                channel: 1,
            },
        };

        // Add language parameter if provided
        if (language) {
            requestBody.lang = language;
        }

        const apiUrl = `${apiHost}/v1/t2a_v2`;

        console.debug('MiniMax TTS Request:', {
            url: apiUrl,
            body: { ...requestBody, voice_setting: { ...requestBody.voice_setting, voice_id: '[REDACTED]' } },
        });

        const apiResponse = await fetch(apiUrl, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'MM-API-Source': 'SillyTavern-TTS',
            },
            body: JSON.stringify(requestBody),
        });

        if (!apiResponse.ok) {
            let errorMessage = `HTTP ${apiResponse.status}`;

            try {
                // Try to parse JSON error response
                /** @type {any} */
                const errorData = await apiResponse.json();
                console.error('MiniMax TTS API error (JSON):', errorData);

                // Check for MiniMax specific error format
                const baseResp = errorData?.base_resp;
                if (baseResp && baseResp.status_code !== 0) {
                    if (baseResp.status_code === 1004) {
                        errorMessage = 'Authentication failed - Please check your API key and API host';
                    } else {
                        errorMessage = `API Error: ${baseResp.status_msg}`;
                    }
                } else {
                    errorMessage =
                        errorData.error?.message ||
                        errorData.message ||
                        errorData.detail ||
                        `HTTP ${apiResponse.status}`;
                }
            } catch (jsonError) {
                // If not JSON, try to read text
                try {
                    const errorText = await apiResponse.text();
                    console.error('MiniMax TTS API error (Text):', errorText);
                    if (errorText && errorText.length > 500) {
                        errorMessage = `HTTP ${apiResponse.status}: Response too large (${errorText.length} characters)`;
                    } else {
                        errorMessage = errorText || `HTTP ${apiResponse.status}`;
                    }
                } catch (textError) {
                    console.error('MiniMax TTS: Failed to read error response:', textError);
                    errorMessage = `HTTP ${apiResponse.status}: Unable to read error details`;
                }
            }

            console.error('MiniMax TTS API request failed:', errorMessage);
            return sendJson(c, { error: errorMessage }, 500);
        }

        // Parse the response
        /** @type {any} */
        let responseData;
        try {
            responseData = await apiResponse.json();
            console.debug('MiniMax TTS Response received');
        } catch (jsonError) {
            console.error('MiniMax TTS: Failed to parse response as JSON:', jsonError);
            return sendJson(c, { error: 'Invalid response format from MiniMax API' }, 500);
        }

        // Check for API error codes in response data
        const baseResp = responseData?.base_resp;
        if (baseResp && baseResp.status_code !== 0) {
            let errorMessage;
            if (baseResp.status_code === 1004) {
                errorMessage = 'Authentication failed - Please check your API key and API host';
            } else {
                errorMessage = `API Error: ${baseResp.status_msg}`;
            }
            console.error('MiniMax TTS API error:', baseResp);
            return sendJson(c, { error: errorMessage }, 500);
        }

        // Process the audio data
        if (responseData.data && responseData.data.audio) {
            // Process hex-encoded audio data
            const hexAudio = responseData.data.audio;

            if (!hexAudio || typeof hexAudio !== 'string') {
                console.error('MiniMax TTS: Invalid audio data format');
                return sendJson(c, { error: 'Invalid audio data format' }, 500);
            }

            // Remove possible prefix and spaces
            const cleanHex = hexAudio.replace(/^0x/, '').replace(/\s/g, '');

            // Validate hex string format
            if (!/^[0-9a-fA-F]*$/.test(cleanHex)) {
                console.error('MiniMax TTS: Invalid hex string format');
                return sendJson(c, { error: 'Invalid audio data format' }, 500);
            }

            // Ensure hex string length is even
            const paddedHex = cleanHex.length % 2 === 0 ? cleanHex : '0' + cleanHex;

            try {
                // Convert hex string to byte array
                const hexMatches = paddedHex.match(/.{1,2}/g);
                if (!hexMatches) {
                    console.error('MiniMax TTS: Failed to parse hex string');
                    return sendJson(c, { error: 'Invalid hex string format' }, 500);
                }
                const audioBytes = new Uint8Array(hexMatches.map((byte) => parseInt(byte, 16)));

                if (audioBytes.length === 0) {
                    console.error('MiniMax TTS: Audio conversion resulted in empty array');
                    return sendJson(c, { error: 'Audio data conversion failed' }, 500);
                }

                console.debug(
                    `MiniMax TTS: Converted ${paddedHex.length} hex characters to ${audioBytes.length} bytes`,
                );

                // Set appropriate headers and send audio data
                return c.body(Buffer.from(audioBytes), 200, { 'Content-Type': getAudioMimeType(format) });
            } catch (conversionError) {
                console.error('MiniMax TTS: Audio conversion error:', conversionError);
                return sendJson(c, { error: `Audio data conversion failed: ${conversionError.message}` }, 500);
            }
        } else if (responseData.data && responseData.data.url) {
            // Handle URL-based audio response
            console.debug('MiniMax TTS: Received audio URL:', responseData.data.url);

            try {
                const audioResponse = await fetch(responseData.data.url);
                if (!audioResponse.ok) {
                    console.error('MiniMax TTS: Failed to fetch audio from URL:', audioResponse.status);
                    return sendJson(c, { error: `Failed to fetch audio from URL: ${audioResponse.status}` }, 500);
                }

                const audioBuffer = await audioResponse.arrayBuffer();
                return c.body(Buffer.from(audioBuffer), 200, { 'Content-Type': getAudioMimeType(format) });
            } catch (urlError) {
                console.error('MiniMax TTS: Error fetching audio from URL:', urlError);
                return sendJson(c, { error: `Failed to fetch audio: ${urlError.message}` }, 500);
            }
        } else {
            // Handle error response
            const errorMessage = responseData.base_resp?.status_msg || responseData.error?.message || 'Unknown error';
            console.error('MiniMax TTS: No valid audio data in response:', responseData);
            return sendJson(c, { error: `API Error: ${errorMessage}` }, 500);
        }
    } catch (error) {
        console.error('MiniMax TTS generation failed:', error);
        return sendJson(c, { error: 'Internal server error' }, 500);
    }
});
