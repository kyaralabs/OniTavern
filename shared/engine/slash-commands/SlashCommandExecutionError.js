import { SlashCommandError } from './SlashCommandError.js';

export class SlashCommandExecutionError extends SlashCommandError {
    /**
     * @param {unknown} cause
     * @param {string} [message]
     * @param {string} [commandName]
     * @param {number} [start]
     * @param {number} [end]
     * @param {string} [commandText]
     * @param {string} [fullText]
     */
    constructor(cause, message, commandName, start, end, commandText, fullText) {
        super(message, fullText, start, { cause });
        this.commandName = commandName;
        this.start = start;
        this.end = end;
        this.commandText = commandText;
    }
}
