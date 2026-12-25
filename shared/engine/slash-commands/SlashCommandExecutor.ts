import { uuidv4 } from '../strings.ts';

import type { SlashCommand } from './SlashCommand.ts';
import type { SlashCommandNamedArgumentAssignment } from './SlashCommandNamedArgumentAssignment.ts';
import type { ParserFlags } from './SlashCommandParser.ts';
import type { SlashCommandUnnamedArgumentAssignment } from './SlashCommandUnnamedArgumentAssignment.ts';

export class SlashCommandExecutor {
    declare start: number;
    injectPipe = true;
    end: number | undefined;
    startNamedArgs: number | undefined;
    endNamedArgs: number | undefined;
    startUnnamedArgs: number | undefined;
    endUnnamedArgs: number | undefined;
    name = '';
    #source: string | null = uuidv4();
    command: SlashCommand | undefined;
    namedArgumentList: SlashCommandNamedArgumentAssignment[] = [];
    unnamedArgumentList: SlashCommandUnnamedArgumentAssignment[] = [];
    parserFlags: ParserFlags | undefined;

    constructor(start = 0) {
        this.start = start;
    }

    // Arguments are either literal strings or closures, including immediate closures.
    *closures() {
        for (const list of [this.namedArgumentList, this.unnamedArgumentList]) {
            for (const { value } of list) {
                if (typeof value !== 'string') yield value;
            }
        }
    }

    get source() {
        return this.#source;
    }
    set source(value) {
        this.#source = value;
        for (const closure of this.closures()) closure.source = value;
    }

    get commandCount(): number {
        let count = 1;
        for (const closure of this.closures()) count += closure.commandCount;
        return count;
    }

    set onProgress(value: (done: number, total: number) => void) {
        for (const closure of this.closures()) closure.onProgress = value;
    }

    get hasImmediateClosure() {
        for (const closure of this.closures()) {
            if (closure.executeNow) return true;
        }
        return false;
    }
}
