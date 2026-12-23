<script lang="ts">
    import type { Connection } from './connection.svelte.ts';
    import { deploymentChanged } from './providers.ts';
    import VertexAccount from './VertexAccount.svelte';

    let { connection }: { connection: Connection } = $props();
    const draft = $derived(connection.draft);
    const options = $derived(draft.options);
    const source = $derived(draft.source);
    const regions = [
        'global',
        'us-central1',
        'us-east1',
        'us-east4',
        'us-west1',
        'us-west2',
        'us-west3',
        'us-west4',
        'europe-west1',
        'europe-west2',
        'europe-west3',
        'europe-west4',
        'europe-west6',
        'europe-central2',
        'asia-northeast1',
        'asia-northeast3',
        'asia-southeast1',
        'asia-south1',
        'australia-southeast1',
    ];
</script>

{#if source === 'azure_openai'}
    <label class="block">
        Azure URL
        <input
            class="field"
            type="url"
            autocomplete="off"
            placeholder="https://your-resource.openai.azure.com/"
            bind:value={options.azure_base_url}
        />
    </label>
    <label class="block">
        Deployment name
        <input class="field" autocomplete="off" spellcheck="false" bind:value={options.azure_deployment_name} />
    </label>
    <label class="block">
        API version
        <input
            class="field"
            autocomplete="off"
            spellcheck="false"
            list="azure-versions"
            bind:value={options.azure_api_version}
        />
    </label>
    <datalist id="azure-versions">
        <option value="2025-04-01-preview"></option>
        <option value="2024-10-21"></option>
    </datalist>
    {#if draft.model && !deploymentChanged(draft, connection.baseline)}
        <p class="text-sm wrap-anywhere">Deployment model · {draft.model}</p>
    {:else}
        <p class="text-sm text-soft">Send by deployment name or check the connection to detect the model.</p>
    {/if}
{:else if source === 'workers_ai'}
    <label class="block">
        Cloudflare account ID
        <input class="field" autocomplete="off" spellcheck="false" bind:value={options.workers_ai_account_id} />
    </label>
{:else if source === 'vertexai'}
    <label class="block">
        Sign in with
        <select
            class="field"
            value={options.vertexai_auth_mode}
            onchange={(e) => {
                options.vertexai_auth_mode = e.currentTarget.value;
                draft.model = connection.choices.id;
            }}
        >
            <option value="express">API key (Express)</option>
            <option value="full">Service account</option>
        </select>
    </label>
    {#if options.vertexai_auth_mode === 'full'}
        <VertexAccount {connection} />
    {/if}
    <label class="block">
        Region
        <input
            class="field"
            list="vertex-regions"
            autocomplete="off"
            spellcheck="false"
            bind:value={options.vertexai_region}
        />
    </label>
    <datalist id="vertex-regions">
        {#each regions as region (region)}<option value={region}></option>{/each}
    </datalist>
    {#if options.vertexai_auth_mode === 'express'}
        <label class="block">
            Project ID
            <input
                class="field"
                autocomplete="off"
                spellcheck="false"
                bind:value={options.vertexai_express_project_id}
            />
        </label>
        <p class="text-[13px] text-soft">Enter your project ID for regions outside us-central1.</p>
    {/if}
{:else if source === 'pollinations'}
    <label class="block">
        Access
        <select class="field" bind:value={options.pollinations_endpoint}>
            <option value="authenticated">API key</option>
            <option value="anonymous">Anonymous (no key)</option>
        </select>
    </label>
{:else if source === 'zai'}
    <label class="block">
        Endpoint
        <select class="field" bind:value={options.zai_endpoint}>
            <option value="common">Common API</option>
            <option value="coding">Coding API</option>
        </select>
    </label>
{:else if source === 'siliconflow' || source === 'minimax'}
    {const field = $derived(source === 'siliconflow' ? 'siliconflow_endpoint' : 'minimax_endpoint')}
    <label class="block">
        Endpoint
        <select class="field" bind:value={options[field]}>
            <option value="global">Global</option>
            <option value="cn">China</option>
        </select>
    </label>
{/if}
