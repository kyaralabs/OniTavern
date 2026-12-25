import { isFalseBoolean, regexFromString, trimToEndSentence, trimToStartSentence } from '../strings.js';
import { SlashCommandBreakController } from './SlashCommandBreakController.js';
import { SlashCommandClosure } from './SlashCommandClosure.js';
import { SlashCommandExecutionError } from './SlashCommandExecutionError.js';
import { SlashCommandNamedArgumentAssignment } from './SlashCommandNamedArgumentAssignment.js';

/** @import { NamedArguments, SlashCommand, UnnamedArguments } from './SlashCommand.js' */

/**
 * @param {object} host
 * @param {typeof import('fuse.js').default} host.Fuse
 * @param {(name:string) => string} host.resolveVariable
 * @param {() => {pick_reroll_seed?:number}} host.metadata
 * @param {() => void} host.saveMetadata
 * @param {(ms: number) => Promise<void>} [host.wait]
 * @param {(strings: TemplateStringsArray, ...values: unknown[]) => string} [host.t]
 * @param {(name: string, args: NamedArguments) => Promise<UnnamedArguments>} [host.runQuickReply]
 * @returns {SlashCommand[]}
 */
export function createPipeCommands({
    Fuse,
    resolveVariable,
    metadata,
    saveMetadata,
    wait,
    t = String.raw,
    runQuickReply,
}) {
    /** @param {UnnamedArguments | undefined} pattern */
    function patternText(pattern) {
        if (!pattern) throw new Error(t`Argument of 'pattern=' cannot be empty`);
        return pattern.toString();
    }

    /** @param {UnnamedArguments | undefined} pattern */
    function expression(pattern) {
        const re = regexFromString(patternText(pattern));
        if (!re) throw new Error(t`The value of 'pattern' argument is not a valid regular expression.`);
        return re;
    }

    /**
     * @param {'array-wrap' | 'array-unwrap'} command
     * @param {UnnamedArguments} value
     */
    function arrayArgument(command, value) {
        if (typeof value === 'string') return value;
        if (value instanceof SlashCommandClosure) {
            throw new SlashCommandExecutionError(
                t`Closures are not supported as unnamed arguments for /${command}. Did you forget to call the closure with parentheses?`,
            );
        }
        throw new SlashCommandExecutionError(t`/${command} does not support multiple unnamed arguments.`);
    }

    return [
        {
            name: 'abort',
            namedArgumentList: [{ name: 'quiet' }],
            callback: ({ _abortController, quiet }, reason) => {
                if (quiet instanceof SlashCommandClosure)
                    throw new Error(t`argument 'quiet' cannot be a closure for command /abort`);
                const controller = /** @type {NonNullable<typeof _abortController>} */ (_abortController);
                controller.abort(
                    reason.toString() || t`/abort command executed`,
                    !isFalseBoolean(quiet?.toString() ?? 'true'),
                );
                return '';
            },
        },
        {
            name: 'fuzzy',
            namedArgumentList: [{ name: 'list' }, { name: 'mode' }, { name: 'threshold' }],
            callback: (args, value) => {
                if (!value || !args.list) return '';
                const threshold = parseFloat(String(args.threshold ?? 0.4));
                if (isNaN(threshold)) return '';
                try {
                    const list = JSON.parse(resolveVariable(String(args.list)));
                    if (!Array.isArray(list)) return '';
                    const options = {
                        includeScore: true,
                        findAllMatches: true,
                        ignoreLocation: true,
                        threshold: Math.max(0, Math.min(1, threshold)),
                    };
                    const text = /** @type {string} */ (value);
                    if (String(args.mode).trim().toLowerCase() === 'best') {
                        const matches = new Fuse(list, options).search(text);
                        return matches.length ? matches[0].item : '';
                    }
                    // First mode looks for each candidate inside the input, in list order.
                    const fuse = new Fuse([text], options);
                    for (const item of list) {
                        if (fuse.search(item).length) return item;
                    }
                } catch {
                    console.warn('WARN: Invalid list argument provided for /fuzzy command');
                }
                return '';
            },
        },
        {
            name: 'reroll-pick',
            namedArgumentList: [],
            callback: (_, value) => {
                const chat = metadata();
                const seed = parseInt(String(value), 10);
                chat.pick_reroll_seed = isNaN(seed) ? (chat.pick_reroll_seed ?? 0) + 1 : seed;
                saveMetadata();
                return String(chat.pick_reroll_seed);
            },
        },
        {
            name: 'pass',
            aliases: ['return'],
            namedArgumentList: [],
            callback: (_, value) => {
                if (!Array.isArray(value)) return value;
                if (value.some((item) => item instanceof SlashCommandClosure))
                    throw new Error(t`Command /pass does not support multiple closures`);
                return JSON.stringify(value);
            },
        },
        {
            name: 'delay',
            aliases: ['wait', 'sleep'],
            namedArgumentList: [],
            callback: async (_, amount) => {
                if (!amount) {
                    console.warn('WARN: No amount provided for /delay command');
                    return '';
                }
                const ms = Number(amount) || 0;
                if (wait) await wait(ms);
                else await new Promise((resolve) => globalThis.setTimeout(resolve, ms));
                return '';
            },
        },
        {
            name: 'run',
            aliases: ['call', 'exec'],
            namedArgumentList: [{ name: 'args', acceptsMultiple: true }],
            callback: async (args, name) => {
                if (!name) throw new Error(t`No name provided for /run command`);
                const scope = args._scope;
                let closure;
                if (name instanceof SlashCommandClosure) {
                    closure = name;
                } else {
                    const key = /** @type {string} */ (name);
                    if (!scope.existsVariable(key)) {
                        if (!runQuickReply) throw new Error(t`Quick Reply extension is not loaded`);
                        return runQuickReply(key, args);
                    }
                    closure = scope.getVariable(key);
                    if (!(closure instanceof SlashCommandClosure)) throw new Error(t`"${name}" is not callable.`);
                    closure.scope.parent = scope;
                    if (args._debugController && !closure.debugController)
                        closure.debugController = args._debugController;
                    closure.providedArgumentList.length = 0;
                    for (const arg of closure.argumentList) {
                        if (!Object.hasOwn(args, arg.name)) continue;
                        const assignment = new SlashCommandNamedArgumentAssignment();
                        assignment.name = arg.name;
                        assignment.value = /** @type {string | SlashCommandClosure} */ (args[arg.name]);
                        closure.providedArgumentList.push(assignment);
                    }
                }
                closure.breakController = new SlashCommandBreakController();
                return (await closure.execute()).pipe ?? '';
            },
        },
        {
            name: 'trimstart',
            namedArgumentList: [],
            callback: (_, value) => trimToStartSentence(/** @type {string} */ (value)),
        },
        {
            name: 'trimend',
            namedArgumentList: [],
            callback: (_, value) => trimToEndSentence(/** @type {string} */ (value)),
        },
        {
            name: 'upper',
            aliases: ['uppercase', 'to-upper'],
            namedArgumentList: [],
            callback: (_, text) => (typeof text === 'string' ? text.toUpperCase() : ''),
        },
        {
            name: 'lower',
            aliases: ['lowercase', 'to-lower'],
            namedArgumentList: [],
            callback: (_, text) => (typeof text === 'string' ? text.toLowerCase() : ''),
        },
        {
            name: 'substr',
            aliases: ['substring'],
            namedArgumentList: [{ name: 'start' }, { name: 'end' }],
            callback: ({ start, end }, text) =>
                typeof text === 'string' ? text.slice(Number(start), end === undefined ? undefined : Number(end)) : '',
        },
        {
            name: 'replace',
            aliases: ['re'],
            namedArgumentList: [{ name: 'mode' }, { name: 'pattern' }, { name: 'replacer' }],
            callback: ({ mode = 'literal', pattern, replacer = '' }, text) => {
                const search = patternText(pattern);
                switch (mode) {
                    case 'literal':
                        return text.toString().replaceAll(search, replacer.toString());
                    case 'regex':
                        // Unlike /test and /match, /replace coerces an invalid pattern to the literal "undefined".
                        return text.toString().replace(regexFromString(search) ?? 'undefined', replacer.toString());
                    default:
                        throw new Error(t`Invalid '/replace mode=' argument specified!`);
                }
            },
        },
        {
            name: 'test',
            namedArgumentList: [{ name: 'pattern' }],
            callback: ({ pattern }, text) => String(expression(pattern).test(text.toString())),
        },
        {
            name: 'match',
            namedArgumentList: [{ name: 'pattern' }],
            callback: ({ pattern }, text) => {
                const re = expression(pattern);
                if (re.global) return JSON.stringify([...text.toString().matchAll(re)]);
                const match = text.toString().match(re);
                return match ? JSON.stringify(match) : '';
            },
        },
        {
            name: 'array-wrap',
            aliases: ['list-wrap'],
            namedArgumentList: [{ name: 'stringify' }],
            callback: ({ stringify }, arg) => {
                const value = arrayArgument('array-wrap', arg);
                if (!value) return '[]';
                try {
                    const parsed = JSON.parse(value);
                    if (Array.isArray(parsed)) return value;
                    if ((typeof parsed === 'object' && parsed !== null) || isFalseBoolean(String(stringify))) {
                        return JSON.stringify([parsed]);
                    }
                } catch {
                    // Plain text is wrapped as a string.
                }
                return JSON.stringify([value]);
            },
        },
        {
            name: 'array-unwrap',
            aliases: ['list-unwrap'],
            namedArgumentList: [],
            callback: (_, arg) => {
                const value = arrayArgument('array-unwrap', arg);
                try {
                    const parsed = JSON.parse(value);
                    if (!Array.isArray(parsed)) return value;
                    const first = parsed[0] ?? '';
                    return typeof first === 'object' ? JSON.stringify(first) : String(first);
                } catch {
                    return value;
                }
            },
        },
    ];
}
