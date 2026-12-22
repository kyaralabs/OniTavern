import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch from 'node-fetch';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import urlJoin from 'url-join';
import _ from 'lodash';
import mime from 'mime-types';

import { getBasicAuthHeader, tryParse } from '../util.ts';
import { nanoGptUrl } from './backends/chat-urls.ts';
import { readSecret, SECRET_KEYS } from './secrets.ts';
import { type Context, createRouter, getUser, send, sendStatus } from '../routing.ts';
import { getBody } from '../request-body.ts';
import type { WebUIConnection } from '../schemas/stable-diffusion.ts';
import { validateFileName } from '../middleware/validateFileName.ts';

const images = createRouter();

images.onError((error, c) => {
    console.error(error);
    return sendStatus(c, 500);
});

type NamedList = 'upscalers' | 'latent-upscale-modes' | 'samplers' | 'schedulers';
type WebUILists = Record<NamedList, { name: string }> & {
    'sd-models': { title: string };
    'sd-vae': { model_name: string };
    'sd-modules': { model_name: string };
};

/** WebUI uses an absolute API path, preserving any query parameters on the supplied URL. */
function webUI(
    body: WebUIConnection,
    operation: keyof WebUILists | 'options' | 'progress' | 'interrupt' | 'txt2img',
    options?: { method: 'POST'; body?: string; signal?: AbortSignal },
) {
    const url = new URL(body.url);
    url.pathname = '/sdapi/v1/' + operation;
    return fetch(url, {
        ...options,
        headers: {
            Authorization: getBasicAuthHeader(body.auth),
            ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
        },
    });
}

async function webUIList<K extends keyof WebUILists>(body: WebUIConnection, operation: K) {
    const result = await webUI(body, operation);
    if (!result.ok) {
        throw new Error('SD WebUI returned an error.');
    }
    return (await result.json()) as WebUILists[K][];
}

async function webUINames(body: WebUIConnection, operation: NamedList) {
    const data = await webUIList(body, operation);
    return data.map((x) => x.name);
}

images.post('/ping', async (c) => {
    const result = await webUI(getBody<'POST /api/sd/ping'>(c), 'options');
    if (!result.ok) {
        throw new Error('SD WebUI returned an error.');
    }
    return sendStatus(c, 200);
});

images.post('/upscalers', async (c) => {
    const body = getBody<'POST /api/sd/upscalers'>(c);
    const [names, latent] = await Promise.all([
        webUINames(body, 'upscalers'),
        webUINames(body, 'latent-upscale-modes'),
    ]);

    // WebUI lists "None" first, then latent upscalers, then the rest.
    names.splice(1, 0, ...latent);
    return send(c, names);
});

images.post('/sd-next/upscalers', async (c) => {
    const names = await webUINames(getBody<'POST /api/sd/sd-next/upscalers'>(c), 'upscalers');
    // SD.Next has no endpoint for latent upscalers.
    names.splice(
        1,
        0,
        'Latent',
        'Latent (antialiased)',
        'Latent (bicubic)',
        'Latent (bicubic antialiased)',
        'Latent (nearest)',
        'Latent (nearest-exact)',
    );
    return send(c, names);
});

images.post('/vaes', async (c) => {
    const body = getBody<'POST /api/sd/vaes'>(c);
    const results = await Promise.allSettled([webUIList(body, 'sd-vae'), webUIList(body, 'sd-modules')]);
    const data = results.find((r) => r.status === 'fulfilled')?.value;
    if (!Array.isArray(data)) {
        throw new Error('SD WebUI returned an error.');
    }
    return send(
        c,
        data.map((x) => x.model_name),
    );
});

images.post('/samplers', async (c) => send(c, await webUINames(getBody<'POST /api/sd/samplers'>(c), 'samplers')));
images.post('/schedulers', async (c) => send(c, await webUINames(getBody<'POST /api/sd/schedulers'>(c), 'schedulers')));

images.post('/models', async (c) => {
    const data = await webUIList(getBody<'POST /api/sd/models'>(c), 'sd-models');
    return send(
        c,
        data.map((x) => ({ value: x.title, text: x.title })),
    );
});

images.post('/get-model', async (c) => {
    const result = await webUI(getBody<'POST /api/sd/get-model'>(c), 'options');
    const data = (await result.json()) as { sd_model_checkpoint?: string };
    return send(c, data.sd_model_checkpoint);
});

images.post('/set-model', async (c) => {
    const body = getBody<'POST /api/sd/set-model'>(c);
    const result = await webUI(body, 'options', {
        method: 'POST',
        body: JSON.stringify({ sd_model_checkpoint: body.model }),
    });
    if (!result.ok) {
        throw new Error('SD WebUI returned an error.');
    }

    const MAX_ATTEMPTS = 10;
    const CHECK_INTERVAL = 2000;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        const response = await webUI(body, 'progress');
        const progressState = (await response.json()) as { progress: number; state: { job_count: number } };
        const progress = progressState.progress;
        const jobCount = progressState.state.job_count;
        if (progress === 0 && jobCount === 0) {
            break;
        }

        console.info(`Waiting for SD WebUI to finish model loading... Progress: ${progress}; Job count: ${jobCount}`);
        await delay(CHECK_INTERVAL);
    }
    return sendStatus(c, 200);
});

images.post('/generate', async (c) => {
    const body = getBody<'POST /api/sd/generate'>(c);
    const { signal } = c.env.incoming;
    try {
        const options = await webUI(body, 'options');
        if (options.ok) {
            const data = (await options.json()) as { forge_preset?: unknown };
            if (!('forge_preset' in data)) {
                _.unset(body, 'override_settings.forge_additional_modules');
            }
        }
    } catch (error) {
        console.error('SD WebUI failed to get options:', error);
    }

    // Leaving during the options check must not interrupt another visitor's generation.
    if (signal.aborted) {
        return RESPONSE_ALREADY_SENT;
    }
    signal.addEventListener('abort', () => {
        webUI(body, 'interrupt', { method: 'POST' }).catch((error) =>
            console.warn('SD WebUI failed to interrupt:', error.message),
        );
    });

    const result = await webUI(body, 'txt2img', {
        method: 'POST',
        body: JSON.stringify(body),
        signal,
    });
    if (!result.ok) {
        const text = await result.text();
        throw new Error('SD WebUI returned an error.', { cause: text });
    }
    return send(c, await result.json());
});

// ComfyUI puts a list of choices first, followed by any widget options.
type ComfyNode<Key extends string> = { input: { required: Record<Key, [string[], ...unknown[]]> } };
type ComfyInfo = {
    KSampler: ComfyNode<'sampler_name' | 'scheduler'>;
    VAELoader: ComfyNode<'vae_name'>;
    CheckpointLoaderSimple: ComfyNode<'ckpt_name'>;
    UNETLoader: ComfyNode<'unet_name'>;
    UnetLoaderGGUF?: ComfyNode<'unet_name'>;
};

async function comfyInfo(body: { url: string }) {
    const result = await fetch(new URL(urlJoin(body.url, '/object_info')));
    if (!result.ok) {
        throw new Error('ComfyUI returned an error.');
    }
    return (await result.json()) as ComfyInfo;
}

images.post('/comfy/ping', async (c) => {
    const result = await fetch(new URL(urlJoin(getBody<'POST /api/sd/comfy/ping'>(c).url, '/system_stats')));
    if (!result.ok) {
        throw new Error('ComfyUI returned an error.');
    }
    return sendStatus(c, 200);
});

images.post('/comfy/samplers', async (c) => {
    const data = await comfyInfo(getBody<'POST /api/sd/comfy/samplers'>(c));
    return send(c, data.KSampler.input.required.sampler_name[0]);
});

images.post('/comfy/models', async (c) => {
    const data = await comfyInfo(getBody<'POST /api/sd/comfy/models'>(c));
    const models = [
        ...data.CheckpointLoaderSimple.input.required.ckpt_name[0].map((it) => ({ value: it, text: it })),
        ...data.UNETLoader.input.required.unet_name[0].map((it) => ({ value: it, text: `UNet: ${it}` })),
        ...(data.UnetLoaderGGUF?.input.required.unet_name[0].map((it) => ({ value: it, text: `GGUF: ${it}` })) ?? []),
    ];
    for (const model of models) {
        model.text = model.text.replace(/\.[^.]*$/, '').replace(/_/g, ' ');
    }
    return send(c, models);
});

images.post('/comfy/schedulers', async (c) => {
    const data = await comfyInfo(getBody<'POST /api/sd/comfy/schedulers'>(c));
    return send(c, data.KSampler.input.required.scheduler[0]);
});

images.post('/comfy/vaes', async (c) => {
    const data = await comfyInfo(getBody<'POST /api/sd/comfy/vaes'>(c));
    return send(c, data.VAELoader.input.required.vae_name[0]);
});

function getComfyWorkflows(c: Context) {
    return fs
        .readdirSync(getUser(c).directories.comfyWorkflows)
        .filter((file) => file[0] !== '.' && file.toLowerCase().endsWith('.json'))
        .sort(Intl.Collator().compare);
}

images.post('/comfy/workflows', (c) => send(c, getComfyWorkflows(c)));

function workflowPath(c: Context, fileName: string) {
    return path.join(getUser(c).directories.comfyWorkflows, sanitize(fileName));
}

images.post('/comfy/workflow', (c) => {
    const { file_name } = getBody<'POST /api/sd/comfy/workflow'>(c);
    let filePath = workflowPath(c, file_name);
    if (!fs.existsSync(filePath)) {
        filePath = path.join(getUser(c).directories.comfyWorkflows, 'Default_Comfy_Workflow.json');
    }
    const data = fs.readFileSync(filePath, 'utf8');
    return send(c, JSON.stringify(data));
});

images.post('/comfy/save-workflow', (c) => {
    const { file_name, workflow } = getBody<'POST /api/sd/comfy/save-workflow'>(c);
    writeFileAtomicSync(workflowPath(c, file_name), workflow, 'utf8');
    return send(c, getComfyWorkflows(c));
});

images.post('/comfy/delete-workflow', (c) => {
    const { file_name } = getBody<'POST /api/sd/comfy/delete-workflow'>(c);
    const filePath = workflowPath(c, file_name);
    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
    }
    return sendStatus(c, 200);
});

type ComfyFile = { filename: string; subfolder: string; type: string };
type ComfyMessage = {
    node_type?: string;
    node_id?: string | number;
    exception_type?: string;
    exception_message?: string;
};
type ComfyJob = {
    status: { status_str: string; messages?: [string, ComfyMessage][] };
    outputs: Record<string, { images?: ComfyFile[]; gifs?: ComfyFile[] }>;
};

images.post('/comfy/generate', async (c) => {
    try {
        const body = getBody<'POST /api/sd/comfy/generate'>(c);
        let item: ComfyJob | undefined;
        const url = new URL(urlJoin(body.url, '/prompt'));

        const { signal } = c.env.incoming;
        signal.addEventListener('abort', () => {
            if (!item) {
                const interruptUrl = new URL(urlJoin(body.url, '/interrupt'));
                fetch(interruptUrl, {
                    method: 'POST',
                    headers: { Authorization: getBasicAuthHeader(body.auth) },
                }).catch((error) => console.warn('ComfyUI failed to interrupt:', error.message));
            }
        });

        const promptResult = await fetch(url, {
            method: 'POST',
            body: body.prompt,
        });
        if (!promptResult.ok) {
            const text = await promptResult.text();
            throw new Error('ComfyUI returned an error.', { cause: tryParse(text) });
        }

        const data = (await promptResult.json()) as { prompt_id: string };
        const id = data.prompt_id;
        const historyUrl = new URL(urlJoin(body.url, `/history/${id}`));
        while (true) {
            const result = await fetch(historyUrl, { signal });
            if (!result.ok) {
                throw new Error('ComfyUI returned an error.');
            }

            const history = (await result.json()) as Record<string, ComfyJob | undefined>;
            item = history[id];
            if (item) {
                break;
            }
            await delay(100);
        }
        if (item.status.status_str === 'error') {
            // Report node tracebacks if available
            const errorMessages =
                item.status.messages
                    ?.filter((message) => message[0] === 'execution_error')
                    .map((message) => {
                        const detail = message[1];
                        return `${detail.node_type} [${detail.node_id}] ${detail.exception_type}: ${detail.exception_message}`;
                    })
                    .join('\n') || '';
            throw new Error(`ComfyUI generation did not succeed.\n\n${errorMessages}`.trim());
        }
        const outputs = Object.values(item.outputs);
        // Some ComfyUI nodes put video files in the same list as animated images.
        const imgInfo = outputs
            .flatMap((it) => it.images ?? [])
            .concat(outputs.flatMap((it) => it.gifs ?? []))
            .find((file) => !String(mime.lookup(file.filename)).startsWith('video/'));
        if (!imgInfo) {
            throw new Error('ComfyUI did not return any recognizable outputs.');
        }
        const imgUrl = new URL(urlJoin(body.url, '/view'));
        imgUrl.search = new URLSearchParams({
            filename: imgInfo.filename,
            subfolder: imgInfo.subfolder,
            type: imgInfo.type,
        }).toString();
        const imgResponse = await fetch(imgUrl);
        if (!imgResponse.ok) {
            throw new Error('ComfyUI returned an error.');
        }
        const format = path.extname(imgInfo.filename).slice(1).toLowerCase() || 'png';
        const imgBuffer = await imgResponse.arrayBuffer();
        return send(c, { format, data: Buffer.from(imgBuffer).toString('base64') });
    } catch (error) {
        console.error('ComfyUI error:', error);
        return send(c, error && typeof error === 'object' && 'message' in error ? error.message : undefined, 500);
    }
});

async function nanoGPT(c: Context, operation: 'models' | 'generate-image') {
    const key = readSecret(getUser(c).directories, SECRET_KEYS.NANOGPT);
    if (!key) {
        console.warn('NanoGPT key not found.');
        return sendStatus(c, 400);
    }

    const generate = operation === 'generate-image';
    const body = generate ? getBody<'POST /api/sd/nanogpt/generate'>(c) : undefined;
    if (generate) {
        console.debug('NanoGPT request:', body);
    }
    const result = await fetch(nanoGptUrl('/' + operation), {
        method: generate ? 'POST' : 'GET',
        body: JSON.stringify(body),
        headers: {
            'x-api-key': key,
            'Content-Type': 'application/json',
        },
    });
    if (!result.ok) {
        const reason = await result.text();
        console.warn('NanoGPT returned an error.', reason);
        if (generate && reason) return c.text(reason, 500);
        return sendStatus(c, 500);
    }

    const data = (await result.json()) as {
        data?: { b64_json?: string; url?: string }[];
        models?: { image?: Record<string, { model: string; name: string }> };
    } | null;
    if (generate) {
        const choice = data?.data?.[0];
        let image = choice?.b64_json;
        // Large images arrive as a download URL instead of inline base64.
        if (!image && choice?.url) {
            const download = await fetch(choice.url);
            if (!download.ok) {
                console.warn('NanoGPT image download failed.', download.status);
                return sendStatus(c, 500);
            }
            image = Buffer.from(await download.arrayBuffer()).toString('base64');
        }
        if (image) return send(c, { image });
    } else {
        const imageModels = data?.models?.image;
        if (imageModels && typeof imageModels === 'object') {
            return send(
                c,
                Object.values(imageModels).map((x) => ({ value: x.model, text: x.name })),
            );
        }
    }

    console.warn('NanoGPT returned invalid data.');
    return sendStatus(c, 500);
}

images.post('/nanogpt/models', (c) => nanoGPT(c, 'models'));
images.post('/nanogpt/generate', (c) => nanoGPT(c, 'generate-image'));

export const router = createRouter(['/comfy', '/nanogpt']);
router.route('/', images);

// Validation failures go to the server's error page. Only the rename itself returns a plain-text 500.
router.post('/comfy/rename-workflow', validateFileName('old_name'), validateFileName('new_name'), (c) => {
    try {
        const body = getBody<'POST /api/sd/comfy/rename-workflow'>(c);
        const { comfyWorkflows } = getUser(c).directories;
        const oldName = sanitize(body.old_name);
        const newName = sanitize(body.new_name);

        if (path.extname(oldName).toLowerCase() !== '.json' || path.extname(newName).toLowerCase() !== '.json') {
            return send(c, 'Only JSON workflow files are allowed', 400);
        }

        const oldPath = path.join(comfyWorkflows, oldName);
        const newPath = path.join(comfyWorkflows, newName);

        if (!fs.existsSync(oldPath)) {
            return send(c, 'Workflow not found', 404);
        }

        if (fs.existsSync(newPath)) {
            return send(c, 'A workflow with that name already exists', 409);
        }

        fs.renameSync(oldPath, newPath);
        return sendStatus(c, 204);
    } catch (error) {
        console.error('ComfyUI workflow rename failed', error);
        return sendStatus(c, 500);
    }
});
