import { z } from 'zod';
import { text } from './provider-fields.ts';

export const speech = {
    'POST /api/speech/elevenlabs/voices': {},
    'POST /api/speech/elevenlabs/voice-settings': {},
    'POST /api/speech/elevenlabs/history': {},
    'POST /api/speech/elevenlabs/history-audio': { body: z.looseObject({ historyItemId: z.string() }) },
    'POST /api/speech/elevenlabs/synthesize': {
        body: z.looseObject({ voiceId: z.string(), request: z.looseObject({}) }),
    },
    'POST /api/speech/elevenlabs/voices/add': {
        body: z.looseObject({ name: text, description: text, labels: text, files: z.array(z.string()).nullish() }),
    },
};
