import type { SlashCommandClosure } from './SlashCommandClosure.ts';

export class SlashCommandNamedArgumentAssignment {
    start: number | undefined;
    end: number | undefined;
    name = '';
    value: string | SlashCommandClosure = '';
}
