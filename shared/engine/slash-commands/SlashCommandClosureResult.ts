import type { UnnamedArguments } from './SlashCommand.ts';

export class SlashCommandClosureResult {
    interrupt = false;
    pipe: UnnamedArguments | undefined;
    isBreak = false;
    isAborted = false;
    isQuietlyAborted = false;
    abortReason: string | undefined;
    isError = false;
    errorMessage: string | undefined;
}
