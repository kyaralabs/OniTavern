<script lang="ts">
    import ChevronRight from '@lucide/svelte/icons/chevron-right';
    import { onMount, tick } from 'svelte';
    import { SvelteURL } from 'svelte/reactivity';
    import type { Reply } from '../../shared/contracts/responses.ts';
    import { api } from './api.ts';
    import mark from './oni.svg';

    type Accounts = Reply<'POST /api/users/list'>;
    type Account = NonNullable<Accounts>[number];

    let accounts = $state.raw<Accounts>();
    let selected = $state.raw<Account>();
    let screen = $state<'loading' | 'choose' | 'password' | 'recover'>('loading');
    let handle = $state('');
    let password = $state('');
    let code = $state('');
    let error = $state('');
    let busy = $state(false);
    let entry = $state<HTMLInputElement>();

    async function run(action: () => Promise<void>) {
        if (busy) return;
        busy = true;
        error = '';
        try {
            await action();
        } catch (reason) {
            error =
                reason instanceof Error && typeof reason.cause === 'number' && reason.cause < 500
                    ? reason.message
                    : 'Could not reach the server. Please try again.';
        } finally {
            busy = false;
        }
    }

    async function load() {
        accounts = await api('POST /api/users/list', {});
        // A 204 means the host asks for a handle instead of listing accounts.
        screen = accounts ? 'choose' : 'password';
    }

    onMount(() => {
        void run(load);
    });

    function choose(account?: Account) {
        handle = account?.handle ?? '';
        password = '';
        error = '';
        selected = account;
        if (account && !account.password) return run(signIn);
        screen = account ? 'password' : 'choose';
        if (account) void tick().then(() => entry?.focus());
    }

    async function recover() {
        await api('POST /api/users/recover-step1', { body: { handle } });
        password = '';
        screen = 'recover';
    }

    function cancel() {
        code = '';
        password = '';
        error = '';
        screen = 'password';
        void tick().then(() => entry?.focus());
    }

    async function signIn() {
        if (screen === 'recover') {
            await api('POST /api/users/recover-step2', { body: { handle, code, newPassword: password } });
            // The code has been consumed even if the following sign-in fails.
            code = '';
            screen = 'password';
        }
        await api('POST /api/users/login', { body: { handle, password } });
        const url = new SvelteURL(location.href);
        url.pathname = '/';
        if (url.searchParams.has('noauto')) url.searchParams.delete('noauto');
        location.replace(url);
    }

    async function submit(event: SubmitEvent) {
        event.preventDefault();
        const forgot = event.submitter?.getAttribute('name') === 'recover';
        await run(forgot ? recover : signIn);
        await tick();
        entry?.focus();
    }
</script>

<svelte:head>
    <title>Sign in · OniTavern</title>
</svelte:head>

{#snippet identity(account: Account)}
    <img
        class="size-11 shrink-0 rounded-full bg-ink/5 object-cover"
        src={account.avatar === '/img/default-user.png' ? '/img/user-default.png' : account.avatar}
        alt=""
    />
    <span class="min-w-0 grow text-left wrap-anywhere">
        <span class="block font-medium">{account.name}</span>
        <span class="block text-sm text-soft">{account.handle}</span>
    </span>
{/snippet}

<main class="grid min-h-dvh place-items-center px-4 py-8">
    <section class="w-full max-w-sm min-w-0 rounded-2xl border border-edge bg-glass p-5 shadow-xl sm:p-7">
        <div class="flex items-center gap-2 text-sm font-medium">
            <img src={mark} alt="" width="28" height="28" /> OniTavern
        </div>
        <h1 class="mt-5 mb-4 text-xl font-semibold tracking-tight">
            {screen === 'choose' ? 'Choose an account' : screen === 'recover' ? 'Reset your password' : 'Sign in'}
        </h1>
        {#if screen === 'loading'}
            {#if error}
                <button class="primary" onclick={() => run(load)}>Try again</button>
            {:else}
                <p role="status" class="text-soft">Loading accounts…</p>
            {/if}
        {:else if screen === 'choose'}
            <div class="space-y-1">
                {#each accounts ?? [] as account (account.handle)}
                    <button class="chat-option py-2" disabled={busy} onclick={() => choose(account)}>
                        {@render identity(account)}
                        <ChevronRight class="shrink-0 text-soft" size={18} />
                    </button>
                {:else}
                    <p class="text-soft">No accounts are available. Contact the server owner.</p>
                {/each}
            </div>
        {:else}
            <form onsubmit={submit}>
                <fieldset disabled={busy} class="min-w-0 space-y-4">
                    {#if selected}
                        <div class="flex items-center gap-3">
                            {@render identity(selected)}
                            {#if screen === 'password'}
                                <button
                                    type="button"
                                    class="min-h-11 text-sm text-accent hover:underline"
                                    onclick={() => choose()}
                                >
                                    Change account
                                </button>
                            {/if}
                        </div>
                        <input type="hidden" name="username" autocomplete="username" value={handle} />
                    {:else}
                        <label class="block text-sm">
                            User handle
                            <input
                                class="field text-base"
                                name="username"
                                autocomplete="username"
                                autocapitalize="none"
                                spellcheck="false"
                                required
                                readonly={screen === 'recover'}
                                bind:value={handle}
                            />
                        </label>
                    {/if}
                    {#if screen === 'recover'}
                        <p class="text-sm text-soft">Enter the six-digit code shown in the server console.</p>
                        <label class="block text-sm">
                            Recovery code
                            <input
                                class="field text-base"
                                name="code"
                                inputmode="numeric"
                                autocomplete="one-time-code"
                                required
                                bind:this={entry}
                                bind:value={code}
                            />
                        </label>
                        <label class="block text-sm">
                            New password
                            <input
                                type="password"
                                class="field text-base"
                                name="new-password"
                                autocomplete="new-password"
                                bind:value={password}
                                aria-describedby="blank-password"
                            />
                        </label>
                        <p id="blank-password" class="text-sm text-soft">Leave this blank to remove the password.</p>
                        <button class="primary w-full" type="submit">Reset password and sign in</button>
                        <button class="min-h-11 w-full text-sm text-soft hover:text-ink" type="button" onclick={cancel}>
                            Cancel
                        </button>
                    {:else}
                        <label class="block text-sm">
                            Password
                            <input
                                type="password"
                                class="field text-base"
                                name="password"
                                autocomplete="current-password"
                                bind:this={entry}
                                bind:value={password}
                            />
                        </label>
                        <button type="submit" class="primary w-full">Sign in</button>
                        <button
                            type="submit"
                            name="recover"
                            class="min-h-11 w-full text-sm text-accent hover:underline"
                        >
                            Forgot password?
                        </button>
                    {/if}
                </fieldset>
            </form>
        {/if}
        {#if error}
            <p role="alert" class="mt-3 text-sm text-accent wrap-anywhere">{error}</p>
        {/if}
    </section>
</main>
