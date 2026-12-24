<script lang="ts">
    import { untrack } from 'svelte';
    let {
        label,
        names,
        value,
        change,
        disabled = false,
        id,
    }: {
        label: string;
        names: string[];
        value: string;
        change: (name: string) => void;
        disabled?: boolean;
        id?: string;
    } = $props();
    const original = untrack(() => value);
</script>

<label class="block">
    {label}
    <select
        {id}
        aria-label={label}
        class="field block text-base sm:text-sm"
        {value}
        {disabled}
        onchange={(e) => change(e.currentTarget.value)}
    >
        <option value="">None</option>
        {#if original && !names.includes(original)}
            <option value={original}>{original} (missing)</option>
        {/if}
        {#if value && value !== original && !names.includes(value)}
            <option {value}>{value} (missing)</option>
        {/if}
        {#each names as name (name)}<option value={name}>{name}</option>{/each}
    </select>
</label>
