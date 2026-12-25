import { SlashCommandError } from './SlashCommandError.ts';

export class SlashCommandExecutionError extends SlashCommandError {
    declare commandName?: string;
    declare start?: number;
    declare end?: number;
    declare commandText?: string;

    constructor(
        cause: unknown,
        message?: string,
        commandName?: string,
        start?: number,
        end?: number,
        commandText?: string,
        fullText?: string,
    ) {
        super(message, fullText, start, { cause });
        this.commandName = commandName;
        this.start = start;
        this.end = end;
        this.commandText = commandText;
    }
}
