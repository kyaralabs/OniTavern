<script lang="ts">
    import ArrowRight from '@lucide/svelte/icons/arrow-right';
    import ExternalLink from '@lucide/svelte/icons/external-link';
    import App from './App.svelte';
    import { Connection } from './connection.svelte.ts';
    import { fields, string } from './fields.ts';
    import mark from './oni.svg';

    const connection = new Connection();
    const initial = connection.load();
    const settings = $derived(connection.settings);
    let name = $derived(connection.accountName || string(settings?.username) || 'User');
    let error = $state('');
    let startPanel = $state<'#connections' | '#characters' | ''>('');
    const connected = $derived(connection.active && !connection.modelProblem);
    const bookmarked = !!location.hash && location.hash !== '#home';
    const action = $derived(bookmarked ? 'Continue' : connected ? 'Choose a character' : 'Set up AI');

    async function begin(event: SubmitEvent) {
        event.preventDefault();
        if (!settings || connection.pending || !name.trim()) return;
        const username = name.trim();
        const avatar = connection.userAvatar;
        const power = settings.power_user;
        const descriptions = fields(power?.persona_descriptions);
        const browse = event.submitter?.getAttribute('name') === 'browse' || connected;
        startPanel = bookmarked ? '' : browse ? '#characters' : '#connections';
        error = '';
        const saved = await connection.savePreferences(settings, {
            ...settings,
            firstRun: false,
            username,
            user_avatar: avatar,
            power_user: {
                ...power,
                personas: { ...fields(power?.personas), [avatar]: username },
                persona_descriptions: {
                    ...descriptions,
                    [avatar]: descriptions[avatar] ?? { description: '', position: 0 },
                },
            },
        });
        if (!saved) error = 'Could not save your name. Try again.';
    }
</script>

<svelte:window
    onbeforeunload={(event) => {
        if (settings?.firstRun && connection.pending) event.preventDefault();
    }}
/>

{#await initial}
    <p role="status" class="p-6 text-center text-soft">Loading settings…</p>
{:then}
    {#if settings?.firstRun}
        <main class="flex min-h-dvh flex-col items-center justify-center px-4 py-6">
            <section
                class="w-full max-w-[26rem] min-w-0 overflow-hidden rounded-2xl border border-edge bg-glass shadow-xl"
            >
                <div
                    class="flex h-32 items-end gap-2 bg-cover bg-center px-6 pb-4 font-medium text-white sm:h-40"
                    style="background-image:linear-gradient(transparent 25%,rgb(12 10 8 / 90%)),url('/backgrounds/tavern%20day.jpg')"
                >
                    <img src={mark} width="28" height="28" alt="" /> OniTavern
                </div>
                <form class="p-6" onsubmit={begin}>
                    <h1 class="text-xl font-semibold tracking-tight">Welcome to the tavern</h1>
                    <p class="mt-2 text-sm text-soft">
                        Choose the name characters will use for you. You can change it later in Characters → Your
                        personas.
                    </p>
                    <label class="mt-5 block text-sm font-medium">
                        Persona name
                        <input
                            class="field text-base"
                            required
                            autocomplete="nickname"
                            bind:value={name}
                            disabled={!!connection.pending}
                        />
                    </label>
                    {#if connection.stale}
                        <p role="alert" class="mt-3 text-sm text-accent">
                            Settings changed in another tab. Reload before continuing.
                        </p>
                        <button class="primary mt-4 w-full" type="button" onclick={() => location.reload()}>
                            Reload
                        </button>
                    {:else}
                        {#if error}<p role="alert" class="mt-3 text-sm text-accent">{error}</p>{/if}
                        <fieldset class="mt-5 min-w-0" disabled={!name.trim() || !!connection.pending}>
                            <button class="primary w-full" type="submit">
                                {connection.pending ? 'Saving…' : action}
                                <ArrowRight size={17} />
                            </button>
                            {#if !bookmarked && !connected}
                                <button class="chat-option mt-1 justify-center text-sm" name="browse" type="submit">
                                    Browse or import characters first
                                </button>
                            {/if}
                        </fieldset>
                    {/if}
                </form>
            </section>
            <a
                href="https://github.com/kyaralabs/OniTavern#readme"
                target="_blank"
                rel="noreferrer"
                class="mt-2 inline-flex min-h-11 items-center gap-2 text-sm text-soft hover:text-ink"
            >
                About OniTavern <ExternalLink size={14} />
            </a>
        </main>
    {:else}
        <App {connection} {startPanel} />
    {/if}
{/await}
