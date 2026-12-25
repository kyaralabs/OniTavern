import { uuidv4 } from '../strings.js';

/** @import { SlashCommand } from './SlashCommand.js' */
/** @import { SlashCommandNamedArgumentAssignment } from './SlashCommandNamedArgumentAssignment.js' */
/** @import { SlashCommandUnnamedArgumentAssignment } from './SlashCommandUnnamedArgumentAssignment.js' */

export class SlashCommandExecutor {
    injectPipe = true;
    /** @type {number | undefined} */ end;
    /** @type {number | undefined} */ startNamedArgs;
    /** @type {number | undefined} */ endNamedArgs;
    /** @type {number | undefined} */ startUnnamedArgs;
    /** @type {number | undefined} */ endUnnamedArgs;
    name = '';
    /** @type {string | null} */ #source = uuidv4();
    /** @type {SlashCommand | undefined} */ command;
    /** @type {SlashCommandNamedArgumentAssignment[]} */ namedArgumentList = [];
    /** @type {SlashCommandUnnamedArgumentAssignment[]} */ unnamedArgumentList = [];
    /** @type {import('./SlashCommandParser.js').ParserFlags | undefined} */ parserFlags;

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

    /** @returns {number} */
    get commandCount() {
        let count = 1;
        for (const closure of this.closures()) count += closure.commandCount;
        return count;
    }

    /** @param {(done:number, total:number) => void} value */
    set onProgress(value) {
        for (const closure of this.closures()) closure.onProgress = value;
    }

    get hasImmediateClosure() {
        for (const closure of this.closures()) {
            if (closure.executeNow) return true;
        }
        return false;
    }
}
