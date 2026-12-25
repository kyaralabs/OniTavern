<script lang="ts">
    import { Dialog } from 'bits-ui';
    import type { Settings } from '../../shared/contracts/settings.ts';
    import type { Character } from './characters.ts';
    import type { Connection } from './connection.svelte.ts';
    import { fields } from './fields.ts';
    import { permission, regexEnabled } from './regex-script.ts';

    let { connection, settings, card }: { connection: Connection; settings: Settings; card?: Character } = $props();
    let error = $state(false);
    const pending = $derived.by(() => {
        if (!regexEnabled(settings) || connection.stale) return;
        const embedded = card?.data.extensions?.regex_scripts;
        if (card && Array.isArray(embedded) && embedded.length) {
            const consent = permission(settings, 'scoped', card.avatar);
            if (consent.ask) return { source: 'the character “' + card.name + '”', consent };
        }
        const preset = fields((settings.oai_settings ?? settings).extensions).regex_scripts;
        if (Array.isArray(preset) && preset.length) {
            const consent = permission(settings, 'preset', connection.presetName);
            if (consent.ask) return { source: 'the writing preset “' + connection.presetName + '”', consent };
        }
    });

    async function choose(allow: boolean) {
        if (!pending || connection.pending) return;
        error = !(await connection.savePreferences(settings, pending.consent.change(allow)));
    }
</script>

{#if pending && !error}
    <Dialog.Root
        open
        onOpenChange={(open) => {
            if (!open) void choose(false);
        }}
    >
        <Dialog.Portal>
            <Dialog.Overlay class="fixed inset-0 z-30 bg-black/55" />
            <Dialog.Content
                class="fixed top-1/2 left-1/2 z-30 w-[min(25rem,94vw)] -translate-1/2 rounded-[15px] border border-edge bg-glass p-5 text-sm wrap-anywhere shadow-xl backdrop-blur-md"
            >
                <Dialog.Title class="text-base font-semibold">Allow embedded regex scripts?</Dialog.Title>
                <Dialog.Description class="mt-2 text-soft">
                    Scripts in {pending.source} can change messages and text sent to the AI. You can review them in
                    Settings → Automation → Regex.
                </Dialog.Description>
                <div class="mt-4 flex justify-end gap-4">
                    <button disabled={!!connection.pending} onclick={() => choose(false)}>Keep off</button>
                    <button class="primary" disabled={!!connection.pending} onclick={() => choose(true)}>
                        Allow scripts
                    </button>
                </div>
            </Dialog.Content>
        </Dialog.Portal>
    </Dialog.Root>
{:else if error}
    <p role="alert" class="fixed bottom-4 left-4 z-30 rounded-lg bg-glass p-3">
        Could not save your choice. Scripts remain off. Check Regex in Settings.
    </p>
{/if}
