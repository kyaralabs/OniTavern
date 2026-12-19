import fs from 'node:fs';
import path from 'node:path';

import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import fetch from 'node-fetch';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import urlJoin from 'url-join';
import _ from 'lodash';
import mime from 'mime-types';

import { delay, disconnectSignal, getBasicAuthHeader, tryParse } from '../util.js';
import { readSecret, SECRET_KEYS } from './secrets.js';
import { createRouter, getBody, getUser, send, sendStatus } from '../routing.js';
import { validateFileName } from '../middleware/validateFileName.js';

const images = createRouter();

images.onError((error, c) => {
    console.error(error);
    return sendStatus(c, 500);
});

/**
 * WebUI uses an absolute API path, preserving any query parameters on the supplied URL.
 * @param {{url: string, auth: string}} body
 * @param {string} operation
 * @param {{method: 'POST', body?: string, signal?: AbortSignal}} [options]
 */
function webUI(body, operation, options) {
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

/**
 * @param {{url: string, auth: string}} body
 * @param {string} operation
 * @returns {Promise<any>}
 */
async function webUIList(body, operation) {
    const result = await webUI(body, operation);
    if (!result.ok) {
        throw new Error('SD WebUI returned an error.');
    }
    return result.json();
}

/**
 * @param {{url: string, auth: string}} body
 * @param {string} operation
 * @returns {Promise<string[]>}
 */
async function webUINames(body, operation) {
    const data = await webUIList(body, operation);
    return data.map((x) => x.name);
}

images.post('/ping', async (c) => {
    const result = await webUI(getBody(c), 'options');
    if (!result.ok) {
        throw new Error('SD WebUI returned an error.');
    }
    return sendStatus(c, 200);
});

images.post('/upscalers', async (c) => {
    const body = getBody(c);
    const [names, latent] = await Promise.all([
        webUINames(body, 'upscalers'),
        webUINames(body, 'latent-upscale-modes'),
    ]);

    // WebUI lists "None" first, then latent upscalers, then the rest.
    names.splice(1, 0, ...latent);
    return send(c, names);
});

images.post('/sd-next/upscalers', async (c) => {
    const names = await webUINames(getBody(c), 'upscalers');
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
    const body = getBody(c);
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

images.post('/samplers', async (c) => send(c, await webUINames(getBody(c), 'samplers')));
images.post('/schedulers', async (c) => send(c, await webUINames(getBody(c), 'schedulers')));

images.post('/models', async (c) => {
    const data = await webUIList(getBody(c), 'sd-models');
    return send(
        c,
        data.map((x) => ({ value: x.title, text: x.title })),
    );
});

images.post('/get-model', async (c) => {
    const result = await webUI(getBody(c), 'options');
    const data = /** @type {any} */ (await result.json());
    return send(c, data.sd_model_checkpoint);
});

images.post('/set-model', async (c) => {
    const body = getBody(c);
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
        const progressState = /** @type {any} */ (await response.json());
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
    const body = getBody(c);
    const signal = disconnectSignal(c.env.outgoing);
    try {
        const options = await webUI(body, 'options');
        if (options.ok) {
            const data = /** @type {any} */ (await options.json());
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

    console.debug('SD WebUI request:', body);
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

/**
 * @param {{ url: string }} body
 * @returns {Promise<any>}
 */
async function comfyInfo(body) {
    const result = await fetch(new URL(urlJoin(body.url, '/object_info')));
    if (!result.ok) {
        throw new Error('ComfyUI returned an error.');
    }
    return result.json();
}

images.post('/comfy/ping', async (c) => {
    const result = await fetch(new URL(urlJoin(getBody(c).url, '/system_stats')));
    if (!result.ok) {
        throw new Error('ComfyUI returned an error.');
    }
    return sendStatus(c, 200);
});

images.post('/comfy/samplers', async (c) => {
    const data = await comfyInfo(getBody(c));
    return send(c, data.KSampler.input.required.sampler_name[0]);
});

images.post('/comfy/models', async (c) => {
    const data = await comfyInfo(getBody(c));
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
    const data = await comfyInfo(getBody(c));
    return send(c, data.KSampler.input.required.scheduler[0]);
});

images.post('/comfy/vaes', async (c) => {
    const data = await comfyInfo(getBody(c));
    return send(c, data.VAELoader.input.required.vae_name[0]);
});

/**
 * Gets the comfy workflows.
 * @param {import('../users.js').UserDirectoryList} directories
 * @returns {string[]} List of comfy workflows
 */
function getComfyWorkflows(directories) {
    return fs
        .readdirSync(directories.comfyWorkflows)
        .filter((file) => file[0] !== '.' && file.toLowerCase().endsWith('.json'))
        .sort(Intl.Collator().compare);
}

images.post('/comfy/workflows', (c) => send(c, getComfyWorkflows(getUser(c).directories)));

/** @param {import('../routing.js').Context} c */
function workflowPath(c) {
    return path.join(getUser(c).directories.comfyWorkflows, sanitize(String(getBody(c).file_name)));
}

images.post('/comfy/workflow', (c) => {
    let filePath = workflowPath(c);
    if (!fs.existsSync(filePath)) {
        filePath = path.join(getUser(c).directories.comfyWorkflows, 'Default_Comfy_Workflow.json');
    }
    const data = fs.readFileSync(filePath, 'utf8');
    return send(c, JSON.stringify(data));
});

images.post('/comfy/save-workflow', (c) => {
    writeFileAtomicSync(workflowPath(c), getBody(c).workflow, 'utf8');
    return send(c, getComfyWorkflows(getUser(c).directories));
});

images.post('/comfy/delete-workflow', (c) => {
    const filePath = workflowPath(c);
    if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
    }
    return sendStatus(c, 200);
});

images.post('/comfy/generate', async (c) => {
    try {
        const body = getBody(c);
        let item;
        const url = new URL(urlJoin(body.url, '/prompt'));

        const signal = disconnectSignal(c.env.outgoing);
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

        /** @type {any} */
        const data = await promptResult.json();
        const id = data.prompt_id;
        const historyUrl = new URL(urlJoin(body.url, `/history/${id}`));
        while (true) {
            const result = await fetch(historyUrl, { signal });
            if (!result.ok) {
                throw new Error('ComfyUI returned an error.');
            }
            /** @type {any} */
            const history = await result.json();
            item = history[id];
            if (item) {
                break;
            }
            await delay(100);
        }
        if (item.status.status_str === 'error') {
            // Report node tracebacks if available
            const errorMessages =
                item.status?.messages
                    ?.filter((it) => it[0] === 'execution_error')
                    .map((it) => it[1])
                    .map((it) => `${it.node_type} [${it.node_id}] ${it.exception_type}: ${it.exception_message}`)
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
        imgUrl.search = `?filename=${imgInfo.filename}&subfolder=${imgInfo.subfolder}&type=${imgInfo.type}`;
        const imgResponse = await fetch(imgUrl);
        if (!imgResponse.ok) {
            throw new Error('ComfyUI returned an error.');
        }
        const format = path.extname(imgInfo.filename).slice(1).toLowerCase() || 'png';
        const imgBuffer = await imgResponse.arrayBuffer();
        return send(c, { format, data: Buffer.from(imgBuffer).toString('base64') });
    } catch (error) {
        console.error('ComfyUI error:', error);
        return send(c, error.message, 500);
    }
});

/**
 * @param {import('../routing.js').Context} c
 * @param {'models' | 'generate-image'} operation
 */
async function nanoGPT(c, operation) {
    const key = readSecret(getUser(c).directories, SECRET_KEYS.NANOGPT);
    if (!key) {
        console.warn('NanoGPT key not found.');
        return sendStatus(c, 400);
    }

    const generate = operation === 'generate-image';
    if (generate) {
        console.debug('NanoGPT request:', getBody(c));
    }
    const result = await fetch('https://nano-gpt.com/api/' + operation, {
        method: generate ? 'POST' : 'GET',
        body: generate ? JSON.stringify(getBody(c)) : undefined,
        headers: {
            'x-api-key': key,
            'Content-Type': 'application/json',
        },
    });
    if (!result.ok) {
        console.warn('NanoGPT returned an error.');
        return sendStatus(c, 500);
    }

    const data = /** @type {any} */ (await result.json());
    if (generate) {
        const image = data?.data?.[0]?.b64_json;
        if (image) {
            return send(c, { image });
        }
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
        const body = getBody(c);
        const { comfyWorkflows } = getUser(c).directories;
        const oldName = sanitize(String(body.old_name));
        const newName = sanitize(String(body.new_name));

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
