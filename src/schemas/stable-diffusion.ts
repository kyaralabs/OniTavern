import { z } from 'zod';

const url = z.string();
const auth = z.string().nullish();
const file_name = z.string();
const webUI = { body: z.looseObject({ url, auth }) };
const comfy = { body: z.looseObject({ url }) };
const workflow = { body: z.looseObject({ file_name }) };

export type WebUIConnection = z.input<typeof webUI.body>;

export const stableDiffusion = {
    'POST /api/sd/ping': webUI,
    'POST /api/sd/get-model': webUI,
    'POST /api/sd/models': webUI,
    'POST /api/sd/samplers': webUI,
    'POST /api/sd/schedulers': webUI,
    'POST /api/sd/upscalers': webUI,
    'POST /api/sd/sd-next/upscalers': webUI,
    'POST /api/sd/vaes': webUI,
    'POST /api/sd/set-model': { body: z.looseObject({ url, auth, model: z.string() }) },
    'POST /api/sd/generate': { body: z.looseObject({ url, auth, override_settings: z.looseObject({}).nullish() }) },
    'POST /api/sd/comfy/ping': comfy,
    'POST /api/sd/comfy/models': comfy,
    'POST /api/sd/comfy/samplers': comfy,
    'POST /api/sd/comfy/schedulers': comfy,
    'POST /api/sd/comfy/vaes': comfy,
    'POST /api/sd/comfy/generate': { body: z.looseObject({ url, auth, prompt: z.string() }) },
    'POST /api/sd/comfy/workflows': {},
    'POST /api/sd/comfy/workflow': workflow,
    'POST /api/sd/comfy/delete-workflow': workflow,
    'POST /api/sd/comfy/save-workflow': { body: z.looseObject({ file_name, workflow: z.string() }) },
    'POST /api/sd/comfy/rename-workflow': { body: z.looseObject({ old_name: z.string(), new_name: z.string() }) },
    'POST /api/sd/nanogpt/models': {},
    'POST /api/sd/nanogpt/generate': { body: z.looseObject({}) },
};
