import {
    ADDITIONAL_PARAMETER_FIELDS,
    custom_prompt_post_processing_types as processing,
    default_settings,
    getAdditionalParameters,
} from '#shared/generation-parameters.ts';
import type { Settings } from '../../shared/contracts/settings.ts';
import { fields } from './fields.ts';
import type { Source } from './providers.ts';

export function requestOptions(settings: Settings, source: Source) {
    const saved = settings.oai_settings ?? settings;
    const mode = saved.custom_prompt_post_processing ?? processing.NONE;
    return {
        ...getAdditionalParameters({ ...default_settings, ...fields(saved) }, source),
        custom_prompt_post_processing: mode === processing.CLAUDE ? processing.MERGE : mode,
    };
}

type RequestOptions = ReturnType<typeof requestOptions>;

export function saveRequestOptions(settings: Settings, source: Source, request: RequestOptions) {
    const saved = settings.oai_settings ?? settings;
    const original = requestOptions(settings, source);
    if (request.custom_prompt_post_processing !== original.custom_prompt_post_processing) {
        saved.custom_prompt_post_processing = request.custom_prompt_post_processing;
    }

    // Custom predates the per-provider map. Keep both layouts and any unrecognized fields.
    const changed = ADDITIONAL_PARAMETER_FIELDS.filter((field) => request[field] !== original[field]);
    if (!changed.length) return;
    if (source === 'custom') {
        for (const field of changed) saved[`custom_${field}`] = request[field];
        return;
    }
    const map = fields(saved.additional_parameters);
    const values = fields(map[source]);
    for (const field of changed) values[field] = request[field];
    if (!ADDITIONAL_PARAMETER_FIELDS.some((field) => request[field])) {
        for (const field of ADDITIONAL_PARAMETER_FIELDS) delete values[field];
    }
    if (Object.keys(values).length) map[source] = values;
    else delete map[source];
    saved.additional_parameters = map;
}

export function parameterSummary(request: RequestOptions, parse: typeof import('yaml').parse) {
    const labels = { include_body: 'added', exclude_body: 'removed', include_headers: 'headers' };
    const names = { include_body: 'body fields', exclude_body: 'removals', include_headers: 'headers' };
    const summary = [];
    for (const field of ADDITIONAL_PARAMETER_FIELDS) {
        if (!request[field].trim()) continue;
        try {
            const value: unknown = parse(request[field], { logLevel: 'error' });
            let count = 0;
            if (field === 'exclude_body' && Array.isArray(value)) count = value.length;
            else if (field === 'exclude_body' && typeof value === 'string') count = 1;
            else for (const row of Array.isArray(value) ? value : [value]) count += Object.keys(fields(row)).length;
            if (count)
                summary.push(count + ' ' + (field === 'include_headers' && count === 1 ? 'header' : labels[field]));
        } catch {
            summary.push('Invalid YAML in ' + names[field]);
        }
    }
    return summary.join(' · ');
}
