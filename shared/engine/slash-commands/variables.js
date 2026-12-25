import { isFalseBoolean, isTrueBoolean } from '../strings.js';
import { convertValueType } from './convertValueType.js';
import { SlashCommandBreakController } from './SlashCommandBreakController.js';
import { SlashCommandClosure } from './SlashCommandClosure.js';

/** @import { NamedArguments, UnnamedArguments, SlashCommand } from './SlashCommand.js' */
/** @import { SlashCommandScope } from './SlashCommandScope.js' */
/** @import { SlashCommandClosureResult } from './SlashCommandClosureResult.js' */
/** @import { Variables } from '../macros/variables.js' */

/** @typedef {SlashCommand['callback']} Callback */

const MAX_LOOPS = 100;

/**
 * The scope filter affects formatted output. The object return always includes both maps.
 * @param {unknown} scope
 * @param {string | undefined} file
 * @param {Record<string, unknown>} local
 * @param {Record<string, unknown>} global
 */
export function variableList(scope, file, local, global) {
    const filter =
        String(scope || '')
            .toLowerCase()
            .trim() || 'all';
    const sections = [];
    const entries = [];
    for (const [name, values] of Object.entries({ local, global })) {
        const rows = Object.entries(values);
        for (const [key, value] of rows) entries.push({ key, value, scope: name });
        if (filter !== 'all' && filter !== name) continue;
        const title = name === 'local' ? `Local variables (${file})` : 'Global variables';
        const text = rows.map(([key, value]) => `${key}: ${value}`).join('\n\n');
        sections.push(`### ${title}:\n${text || `No ${name} variables`}`);
    }
    return { entries, text: sections.join('\n\n') };
}

/**
 * @param {string | undefined} rule
 * @param {string | number | undefined} a
 * @param {string | number | undefined} b
 */
function evalBoolean(rule, a, b) {
    if (a === undefined) {
        throw new Error('Left operand is not provided');
    }

    // If right-hand side was not provided, we just check if the left side is truthy
    if (b === undefined) {
        switch (rule) {
            case undefined:
            case 'not': {
                const resultOnTruthy = rule !== 'not';
                if (isTrueBoolean(String(a))) return resultOnTruthy;
                if (isFalseBoolean(String(a))) return !resultOnTruthy;
                return a ? resultOnTruthy : !resultOnTruthy;
            }
            default:
                throw new Error(
                    `Unknown boolean comparison rule for truthy check. If right operand is not provided, the rule must not provided or be 'not'. Provided: ${rule}`,
                );
        }
    }

    // If no rule was provided, we are implicitly using 'eq', as defined for the slash commands
    rule ??= 'eq';

    if (typeof a === 'number' && typeof b === 'number') {
        // only do numeric comparison if both operands are numbers
        switch (rule) {
            case 'gt':
                return a > b;
            case 'gte':
                return a >= b;
            case 'lt':
                return a < b;
            case 'lte':
                return a <= b;
            case 'eq':
                return a === b;
            case 'neq':
                return a !== b;
            case 'in':
            case 'nin':
                // Fall through to string comparison. Otherwise you could not check if 12345 contains 45 for example.
                console.debug(
                    `Boolean comparison rule '${rule}' is not supported for type number. Falling back to string comparison.`,
                );
                break;
            default:
                throw new Error(
                    `Unknown boolean comparison rule for type number. Accepted: gt, gte, lt, lte, eq, neq. Provided: ${rule}`,
                );
        }
    }

    // otherwise do case-insensitive string comparison, stringify non-strings
    const aString = typeof a === 'string' ? a.toLowerCase() : JSON.stringify(a).toLowerCase();
    const bString = typeof b === 'string' ? b.toLowerCase() : JSON.stringify(b).toLowerCase();

    switch (rule) {
        case 'in':
            return aString.includes(bString);
        case 'nin':
            return !aString.includes(bString);
        case 'eq':
            return aString === bString;
        case 'neq':
            return aString !== bString;
        default:
            throw new Error(
                `Unknown boolean comparison rule for type string. Accepted: in, nin, eq, neq. Provided: ${rule}`,
            );
    }
}

/**
 * @param {Variables['local']} scope
 * @returns {Record<'set'|'get'|'add'|'inc'|'dec'|'flush', Callback>}
 */
function storedVariables(scope) {
    return {
        set: (args, value) => String(scope.set(/** @type {string} */ (args.key || args.name), value, args)),
        get: (args, value) => String(scope.get(String(value), args)),
        add: (args, value) => String(scope.add(/** @type {string} */ (args.key || args.name), value)),
        inc: (_, value) => String(scope.inc(String(value))),
        dec: (_, value) => String(scope.dec(String(value))),
        flush: async (_, value) =>
            scope.del(String(value instanceof SlashCommandClosure ? (await value.execute()).pipe : value)),
    };
}

/**
 * /let declares a new binding, /var reads or updates the nearest one.
 * @param {boolean} declare
 * @returns {Callback}
 */
function scopedVariable(declare) {
    return (args, input) => {
        const parts = Array.isArray(input) ? input : [input];
        const named = args.key !== undefined;
        const key = named ? args.key : parts.shift();
        if (typeof key !== 'string') throw new Error('Key must be a string');

        const supplied = named ? args._hasUnnamedArgument : parts.length > 0;
        const value = supplied ? (typeof parts[0] === 'string' ? parts.join(' ') : parts[0]) : undefined;
        const { index, as } = /** @type {{index?: string, as?: string}} */ (args);
        if (declare) args._scope.letVariable(key, value);
        else if (supplied) args._scope.setVariable(key, value, index, as);
        else return args._scope.getVariable(key, index);
        return value ?? '';
    };
}

/** @type {Callback} */
function length(_, value) {
    try {
        value = JSON.parse(String(value));
    } catch {
        // Use the original text if it isn't JSON.
    }
    if (Array.isArray(value) || typeof value === 'string') return String(value.length);
    if (typeof value === 'object') return String(Object.keys(value).length);
    if (typeof value === 'number') return String(String(value).length);
    return '0';
}

/**
 * @param {string | number | boolean | object} a
 * @param {string | number | boolean | object} b
 */
function compare(a, b) {
    if (typeof a !== typeof b) {
        a = typeof a;
        b = typeof b;
    }
    return a > b ? 1 : a < b ? -1 : 0;
}

/** @type {Callback} */
function sort(args, value) {
    let parsed;
    if (typeof value === 'string') {
        try {
            parsed = JSON.parse(value);
        } catch {
            return value;
        }
    } else {
        parsed = value;
    }
    if (Array.isArray(parsed)) {
        parsed.sort(compare);
    } else if (typeof parsed === 'object') {
        const values = parsed;
        const keys = Object.keys(values);
        parsed = isFalseBoolean(/** @type {string} */ (args.keysort))
            ? keys.sort((a, b) => compare(values[a], values[b]))
            : keys.sort(compare);
    }
    return JSON.stringify(parsed);
}

/** @type {Callback} */
function rand(args, value) {
    const from = Number(args.from ?? 0);
    const to = Number(args.to ?? (value || 1));
    const result = from + Math.random() * (to - from);
    if (args.round == 'round') return String(Math.round(result));
    if (args.round == 'ceil') return String(Math.ceil(result));
    if (args.round == 'floor') return String(Math.floor(result));
    return String(result);
}

/** @param {NamedArguments} args */
function loopLimit(args) {
    if (args.guard instanceof SlashCommandClosure)
        throw new Error("argument 'guard' cannot be a closure for command /while");
    return isFalseBoolean(args.guard?.toString() ?? '') ? Number.MAX_SAFE_INTEGER : MAX_LOOPS;
}

/** @param {UnnamedArguments} parts */
function body(parts) {
    if (!Array.isArray(parts)) return parts;
    return parts[0] instanceof SlashCommandClosure ? parts[0] : parts.join(' ');
}

/**
 * @param {object} host
 * @param {Variables} host.variables
 * @param {(ms: number) => Promise<void>} [host.wait]
 * @param {(text:string, args:NamedArguments) => SlashCommandClosure} host.parse
 * @param {(text:string, args:NamedArguments) => Promise<SlashCommandClosureResult>} host.execute
 * @param {(args:NamedArguments) => Promise<string>} host.list
 */
export function createVariableCommands({ variables, parse, execute, list, wait }) {
    /**
     * @param {string} name
     * @param {SlashCommandScope | null} [scope]
     */
    function resolveVariable(name, scope = null) {
        if (scope?.existsVariable(name)) return scope.getVariable(name);
        if (variables.local.has(name)) return variables.local.get(name);
        if (variables.global.has(name)) return variables.global.get(name);
        return name;
    }

    /** @param {NamedArguments} args */
    function matches(args) {
        /** @param {UnnamedArguments | undefined} value */
        function operand(value) {
            if (value === undefined || value === '') return value;
            // Literal numbers take priority over variables, but whitespace is not zero.
            if (typeof value === 'string' && value.trim() && !isNaN(Number(value))) return Number(value);
            return resolveVariable(String(value), args._scope) ?? '';
        }
        const left = operand(args.a ?? args.left ?? args.first ?? args.x);
        const right = operand(args.b ?? args.right ?? args.second ?? args.y);
        return evalBoolean(/** @type {string | undefined} */ (args.rule), left, right);
    }

    /**
     * @param {string | SlashCommandClosure} command
     * @param {NamedArguments} args
     */
    function run(command, args) {
        if (command instanceof SlashCommandClosure) return command.execute();
        if (command.startsWith('"') && command.endsWith('"')) command = command.slice(1, -1);
        return execute(command, args);
    }

    /**
     * @param {NamedArguments} args
     * @param {UnnamedArguments} value
     */
    async function conditional(args, value) {
        const command = matches(args) ? body(value) : args.else;
        if (!command || Array.isArray(command)) return '';
        return (await run(command, args))?.pipe ?? '';
    }

    /**
     * @param {boolean} counted
     * @returns {Callback}
     */
    function loop(counted) {
        return async (args, value) => {
            const limit = loopLimit(args);
            const parts = Array.isArray(value) ? value : String(value).split(' ');
            const iterations = counted ? Math.min(Number(parts[0]), limit) : limit;
            const command = body(counted ? parts.slice(1) : parts);
            let result;
            for (let i = 0; i < iterations; i++) {
                // Let the web interface process Pause and Stop even with guard=off and a synchronous body.
                if (wait && i && i % MAX_LOOPS === 0) {
                    await wait(0);
                    if (args._abortController?.signal.aborted) break;
                }
                if (!counted && (!matches(args) || !command)) break;
                if (command instanceof SlashCommandClosure) {
                    command.breakController = new SlashCommandBreakController();
                    if (counted) command.scope.setMacro('timesIndex', i);
                }
                const script =
                    counted && typeof command === 'string'
                        ? command.replace(/\{\{timesIndex\}\}/g, String(i))
                        : command;
                result = await run(script, args);
                if (result.isAborted || result.isBreak) break;
            }
            return result?.pipe ?? '';
        };
    }

    /**
     * @param {UnnamedArguments} value
     * @param {SlashCommandScope} scope
     */
    function numericSeries(value, scope) {
        if (typeof value === 'number') return [value];
        /** @type {unknown[]} */
        let values = Array.isArray(value) ? value : /** @type {string} */ (value).split(' ');
        if (values.length === 1 && typeof values[0] === 'string') {
            values = values[0].startsWith('[') ? convertValueType(values[0], 'array') : values[0].split(' ');
        }
        return values
            .map((item) => (typeof item === 'string' ? item.trim() : item))
            .filter((item) => item !== '')
            .map((item) => (isNaN(Number(item)) ? Number(resolveVariable(String(item), scope)) : Number(item)))
            .filter((item) => !isNaN(item));
    }

    /**
     * @param {string} name
     * @param {Callback} callback
     * @param {Pick<SlashCommand,'aliases'|'splitUnnamedArgument'|'splitUnnamedArgumentCount'>} [options]
     */
    function command(name, callback, options) {
        return { name, callback, namedArgumentList: [], ...options };
    }

    /**
     * @param {string} name
     * @param {(values: number[]) => number} operation
     * @param {boolean} [splitUnnamedArgument]
     */
    function math(name, operation, splitUnnamedArgument = true) {
        return command(
            name,
            (args, value) => {
                if (!value) return '0';
                const values = numericSeries(value, args._scope);
                const result = values.length ? operation(values) : 0;
                return String(isNaN(result) ? 0 : result);
            },
            { splitUnnamedArgument },
        );
    }

    /** @param {'div' | 'mod'} name */
    function division(name) {
        return math(name, ([a, b]) => {
            if (b === 0) {
                console.warn('Division by zero.');
                return 0;
            }
            return name === 'div' ? a / b : a % b;
        });
    }

    const local = storedVariables(variables.local);
    const global = storedVariables(variables.global);
    const split = { splitUnnamedArgument: true };
    const pair = { ...split, splitUnnamedArgumentCount: 1 };

    const commands = [
        command('listvar', list, { aliases: ['listchatvar'] }),
        command('setvar', local.set, { aliases: ['setchatvar'] }),
        command('getvar', local.get, { aliases: ['getchatvar'] }),
        command('addvar', local.add, { aliases: ['addchatvar'] }),
        command('setglobalvar', global.set),
        command('getglobalvar', global.get),
        command('addglobalvar', global.add),
        command('incvar', local.inc, { aliases: ['incchatvar'] }),
        command('decvar', local.dec, { aliases: ['decchatvar'] }),
        command('incglobalvar', global.inc),
        command('decglobalvar', global.dec),
        command('if', conditional, split),
        command('while', loop(false), split),
        command('times', loop(true), pair),
        command('flushvar', local.flush, { aliases: ['flushchatvar'] }),
        command('flushglobalvar', global.flush),
        math('add', (values) => values.reduce((a, b) => a + b, 0)),
        math('mul', (values) => values.reduce((a, b) => a * b, 1)),
        math('max', (values) => Math.max(...values)),
        math('min', (values) => Math.min(...values)),
        math('sub', (values) => values.reduce((a, b) => a - b)),
        division('div'),
        division('mod'),
        math('pow', ([a, b]) => Math.pow(a, b)),
        math('sin', ([a]) => Math.sin(a), false),
        math('cos', ([a]) => Math.cos(a), false),
        math('log', ([a]) => Math.log(a), false),
        math('abs', ([a]) => Math.abs(a), false),
        math('sqrt', ([a]) => Math.sqrt(a), false),
        math('round', ([a]) => Math.round(a), false),
        command('len', length, { aliases: ['length'] }),
        command('sort', sort),
        command('rand', rand),
        command('var', scopedVariable(false), pair),
        command('let', scopedVariable(true), pair),
        command('closure-serialize', (_, value) => {
            if (!(value instanceof SlashCommandClosure)) throw new Error('unnamed argument must be a closure');
            return value.rawText;
        }),
        command('closure-deserialize', (args, value) => {
            const closure = parse(/** @type {string} */ (value), args);
            closure.scope.parent = args._scope;
            return closure;
        }),
    ];

    return { commands, resolveVariable };
}
