import type { SlashCommandClosure } from './SlashCommandClosure.ts';

export class SlashCommandUnnamedArgumentAssignment {
    start: number | undefined;
    end: number | undefined;
    value: string | SlashCommandClosure = '';
}
