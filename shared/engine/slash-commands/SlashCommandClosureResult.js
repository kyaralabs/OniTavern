export class SlashCommandClosureResult {
    interrupt = false;
    /** @type {import('./SlashCommand.js').UnnamedArguments | undefined} */ pipe;
    isBreak = false;
    isAborted = false;
    isQuietlyAborted = false;
    /** @type {string | undefined} */ abortReason;
    isError = false;
    /** @type {string | undefined} */ errorMessage;
}
