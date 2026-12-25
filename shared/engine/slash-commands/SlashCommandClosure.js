import { substituteParams } from '../macros/macro-system.js';
import { escapeRegex, uuidv4 } from '../strings.js';
import { SlashCommandBreak } from './SlashCommandBreak.js';
import { SlashCommandBreakPoint } from './SlashCommandBreakPoint.js';
import { SlashCommandClosureResult } from './SlashCommandClosureResult.js';
import { SlashCommandExecutionError } from './SlashCommandExecutionError.js';
import { SlashCommandScope } from './SlashCommandScope.js';

/** @import { SlashCommand, NamedArguments, UnnamedArguments } from './SlashCommand.js' */
/** @import { SlashCommandAbortController } from './SlashCommandAbortController.js' */
/** @import { SlashCommandBreakController } from './SlashCommandBreakController.js' */
/** @import { SlashCommandDebugController } from './SlashCommandDebugController.js' */
/** @import { SlashCommandExecutor } from './SlashCommandExecutor.js' */
/** @import { SlashCommandNamedArgumentAssignment } from './SlashCommandNamedArgumentAssignment.js' */

/** @param {string} value */
function unescapeBraces(value) {
    return value.replace(/\\\{/g, '{').replace(/\\\}/g, '}');
}

export class SlashCommandClosure {
    /** @type {boolean} */ executeNow = false;
    /** @type {SlashCommandNamedArgumentAssignment[]} */ argumentList = [];
    /** @type {SlashCommandNamedArgumentAssignment[]} */ providedArgumentList = [];
    /** @type {SlashCommandExecutor[]} */ executorList = [];
    /** @type {SlashCommandAbortController | null | undefined} */ abortController;
    /** @type {SlashCommandBreakController | undefined} */ breakController;
    /** @type {SlashCommandDebugController | null | undefined} */ debugController;
    /** @type {((done: number, total: number) => void) | null | undefined} */ onProgress;
    rawText = '';
    fullText = '';
    parserContext = '';
    /** @type {import('./SlashCommandParser.js').ParserFlags | undefined} */ parserFlags;
    /** @type {string | null} */ #source = uuidv4();
    get source() {
        return this.#source;
    }
    set source(value) {
        this.#source = value;
        for (const executor of this.executorList) {
            executor.source = value;
        }
    }

    /**@type {number}*/
    get commandCount() {
        return this.executorList.map((executor) => executor.commandCount).reduce((sum, cur) => sum + cur, 0);
    }

    /** @param {SlashCommandScope | null} [parent] */
    constructor(parent) {
        this.scope = new SlashCommandScope(parent);
    }

    toString() {
        return `[Closure]${this.executeNow ? '()' : ''}`;
    }

    /**
     * Performs parameter substitution using the macro engine.
     * @param {string} text Text to substitute
     * @param {SlashCommandScope | null} [scope] Script scope
     * @returns {UnnamedArguments} Substituted text or list of strings/closures
     */
    substituteParams(text, scope = null) {
        scope ??= this.scope;
        /** @type {Record<string, import('../macros/MacroEnv.types.js').DynamicMacroValue>} */
        const dynamicMacros = {
            pipe: ({ normalize }) => normalize(scope.pipe),
            var: {
                strictArgs: false,
                list: { min: 1, max: 2 },
                handler: (context) => {
                    try {
                        const [key, index] = context.list ?? [];
                        return scope.getVariable(key, index);
                    } catch (error) {
                        console.warn('{{var}} dynamic macro execution error:', error);
                        return '';
                    }
                },
            },
        };

        // Special marker to denote closures in the substituted text
        const CLOSURE_BOUNDARY = '\uFFF0~CLOSURE~\uFFF0';
        /** @type {Map<string, SlashCommandClosure>} */
        const closures = new Map();
        /** @type {Record<string, { args: (string|RegExp)[], value: string|number|SlashCommandClosure }[]>} */
        const customMacros = {};

        // Match exact arguments first, then the most specific wildcard.
        const macroList = scope.macroList.toSorted((a, b) => {
            if (a.key.includes('*') && !b.key.includes('*')) return 1;
            if (!a.key.includes('*') && b.key.includes('*')) return -1;
            if (a.key.includes('*') && b.key.includes('*')) return b.key.indexOf('*') - a.key.indexOf('*');
            return 0;
        });
        for (const macro of macroList) {
            const [name, ...rest] = macro.key.split('::');
            if (!Object.hasOwn(customMacros, name)) {
                customMacros[name] = [];
            }
            // /qr-arg accepts both a catch-all (*) and patterns such as item*.
            const args = rest.map((arg) =>
                arg.includes('*') ? new RegExp('^' + arg.split('*').map(escapeRegex).join('.*') + '$', 's') : arg,
            );
            customMacros[name].push({ args, value: macro.value });
        }

        for (const [macroName, macroArguments] of Object.entries(customMacros)) {
            dynamicMacros[macroName] = {
                strictArgs: false,
                list: true,
                handler: (context) => {
                    const list = context.list ?? [];
                    const replacer = macroArguments.find(
                        ({ args }) =>
                            args.length === list.length &&
                            args.every((arg, index) =>
                                typeof arg === 'string' ? arg === list[index] : arg.test(list[index]),
                            ),
                    )?.value;
                    if (replacer instanceof SlashCommandClosure) {
                        replacer.abortController = this.abortController;
                        replacer.breakController = this.breakController;
                        replacer.scope.parent = this.scope;
                        if (this.debugController && !replacer.debugController) {
                            replacer.debugController = this.debugController;
                        }

                        const closureKey = uuidv4();
                        closures.set(closureKey, replacer);
                        return `${CLOSURE_BOUNDARY}${closureKey}${CLOSURE_BOUNDARY}`;
                    }

                    return String(replacer ?? '');
                },
            };
        }

        const substitutedText = substituteParams(text, { dynamicMacros });

        // If any closures were inserted, split the text accordingly
        if (closures.size > 0) {
            const parts = substitutedText
                .split(CLOSURE_BOUNDARY)
                .map((part) => closures.get(part) ?? part)
                .filter(Boolean);
            return parts.length === 1 ? parts[0] : parts;
        }

        // No closures, return substituted text as-is
        return substitutedText;
    }

    getCopy() {
        const closure = new SlashCommandClosure();
        closure.scope = this.scope.getCopy();
        closure.executeNow = this.executeNow;
        closure.argumentList = this.argumentList;
        closure.providedArgumentList = this.providedArgumentList;
        closure.executorList = this.executorList;
        closure.abortController = this.abortController;
        closure.breakController = this.breakController;
        closure.debugController = this.debugController;
        closure.rawText = this.rawText;
        closure.fullText = this.fullText;
        closure.parserContext = this.parserContext;
        closure.parserFlags = this.parserFlags;
        closure.source = this.source;
        closure.onProgress = this.onProgress;
        return closure;
    }

    /**
     *
     * @returns {Promise<SlashCommandClosureResult>}
     */
    async execute() {
        // Execute a copy so later calls (loops, /run) start with a fresh scope.
        const closure = this.getCopy();
        const gen = closure.executeDirect();
        let step;
        while (!step?.done) {
            step = await gen.next(this.debugController?.testStepping(this) ?? false);
            if (!(step.value instanceof SlashCommandClosureResult) && this.debugController) {
                this.debugController.isStepping = await this.debugController.awaitBreakPoint(
                    step.value.closure,
                    step.value.executor,
                );
            }
        }
        return step.value;
    }

    async *executeDirect() {
        this.debugController?.down(this);
        // Bind defaults locally, then resolve supplied arguments in the caller's scope.
        for (const list of [this.argumentList, this.providedArgumentList]) {
            const provided = list === this.providedArgumentList;
            for (const arg of list) {
                /** @type {UnnamedArguments | undefined} */
                let value = arg.value;
                if (value instanceof SlashCommandClosure) {
                    value.scope.parent = this.scope;
                    value.breakController = this.breakController;
                    if (value.executeNow) value = (await value.execute()).pipe;
                } else {
                    value = this.substituteParams(value, provided ? this.scope.parent : this.scope);
                }
                if (typeof value === 'string') value = unescapeBraces(value);
                if (provided) this.scope.setVariable(arg.name, value);
                else this.scope.letVariable(arg.name, value);
            }
        }

        if (this.executorList.length == 0) {
            this.scope.pipe = '';
        }
        const stepper = this.executeStep();
        let step;
        while (!step?.done && !this.breakController?.isBreak) {
            // get executor before execution
            step = await stepper.next();
            if (step.value instanceof SlashCommandBreakPoint) {
                console.log('encountered SlashCommandBreakPoint');
                if (this.debugController) {
                    // resolve args
                    await stepper.next();
                    // "execute" breakpoint
                    await stepper.next();
                    // get next executor
                    step = await stepper.next();
                    // Pause before resolving immediate closures so the debugger can step into them.
                    if (!step.done && step.value.hasImmediateClosure) {
                        this.debugController.isStepping = yield { closure: this, executor: step.value };
                    } else {
                        this.debugController.isStepping = true;
                        this.debugController.stepStack[this.debugController.stepStack.length - 1] = true;
                    }
                }
            } else if (!step.done && this.debugController?.testStepping(this)) {
                this.debugController.isSteppingInto = false;
                if (step.value.hasImmediateClosure) {
                    this.debugController.isStepping = yield { closure: this, executor: step.value };
                }
            }
            // resolve args
            step = await stepper.next();
            if (step.value instanceof SlashCommandBreak) {
                console.log('encountered SlashCommandBreak');
                if (this.breakController) {
                    this.breakController?.break();
                    break;
                }
            } else if (!step.done && this.debugController?.testStepping(this)) {
                this.debugController.isSteppingInto = false;
                this.debugController.isStepping = yield { closure: this, executor: step.value };
            }
            // execute executor
            step = await stepper.next();
        }

        // if execution has returned a closure result, return that (should only happen on abort)
        if (step?.value instanceof SlashCommandClosureResult) {
            this.debugController?.up();
            return step.value;
        }
        /**@type {SlashCommandClosureResult} */
        const result = Object.assign(new SlashCommandClosureResult(), {
            pipe: this.scope.pipe,
            isBreak: this.breakController?.isBreak ?? false,
        });
        this.debugController?.up();
        return result;
    }
    /**
     * Generator that steps through the executor list.
     * Every executor is split into three steps:
     *  - before arguments are resolved
     *  - after arguments are resolved
     *  - after execution
     */
    async *executeStep() {
        let done = 0;
        let isFirst = true;
        for (const executor of this.executorList) {
            this.onProgress?.(done, this.commandCount);
            if (this.debugController) {
                this.debugController.setExecutor(executor);
                this.debugController.namedArguments = undefined;
                this.debugController.unnamedArguments = undefined;
            }
            // Finish any work sharing the macro registry before expanding the next command's arguments.
            if (this.abortController?.beforeCommand) await this.abortController.beforeCommand(executor.command?.name);
            // yield before doing anything with this executor, the debugger might want to do
            // something with it (e.g., breakpoint, immediate closures that need resolving
            // or stepping into)
            yield executor;
            const args = /** @type {NamedArguments} */ ({
                _scope: this.scope,
                _parserFlags: executor.parserFlags,
                _abortController: this.abortController,
                _debugController: this.debugController,
                _hasUnnamedArgument: executor.unnamedArgumentList.length > 0,
            });
            if (executor instanceof SlashCommandBreakPoint) {
                // nothing to do for breakpoints, just raise counter and yield for "before exec"
                done++;
                yield executor;
            } else if (executor instanceof SlashCommandBreak) {
                // /break need to resolve the unnamed arg and put it into pipe, then yield
                // for "before exec"
                const value = await this.substituteUnnamedArgument(executor, isFirst, args);
                done += this.executorList.length - this.executorList.indexOf(executor);
                this.scope.pipe = value ?? this.scope.pipe;
                yield executor;
            } else {
                // regular commands do all the argument resolving logic...
                await this.substituteNamedArguments(executor, args);
                const value = await this.substituteUnnamedArgument(executor, isFirst, args);

                let abortResult = await this.testAbortController();
                if (abortResult) {
                    return abortResult;
                }
                if (this.debugController) {
                    this.debugController.namedArguments = args;
                    this.debugController.unnamedArguments = value ?? '';
                }
                // then yield for "before exec"
                yield executor;
                // followed by command execution
                executor.onProgress = (subDone) => this.onProgress?.(done + subDone, this.commandCount);
                const isStepping = this.debugController?.testStepping(this) ?? false;
                if (this.debugController) {
                    this.debugController.isStepping = this.debugController.isSteppingInto;
                }
                try {
                    if (!executor.command) throw new Error(`Unknown command: "/${executor.name}"`);
                    this.scope.pipe = await executor.command.callback(args, value ?? '');
                } catch (ex) {
                    throw new SlashCommandExecutionError(
                        ex,
                        ex instanceof Error ? ex.message : String(ex),
                        executor.name,
                        executor.start,
                        executor.end,
                        this.fullText.slice(executor.start, executor.end),
                        this.fullText,
                    );
                }
                if (this.debugController) {
                    this.debugController.namedArguments = undefined;
                    this.debugController.unnamedArguments = undefined;
                    this.debugController.isStepping = isStepping;
                }
                this.#lintPipe(executor.command);
                done += executor.commandCount;
                this.onProgress?.(done, this.commandCount);
                abortResult = await this.testAbortController();
                if (abortResult) {
                    return abortResult;
                }
            }
            // finally, yield for "after exec"
            yield executor;
            isFirst = false;
        }
    }

    async testPaused() {
        while (!this.abortController?.signal?.aborted && this.abortController?.signal?.paused) {
            await new Promise((resolve) => globalThis.setTimeout(resolve, 200));
        }
    }
    async testAbortController() {
        await this.testPaused();
        if (this.abortController?.signal?.aborted) {
            const result = new SlashCommandClosureResult();
            result.isAborted = true;
            result.isQuietlyAborted = this.abortController.signal.isQuiet;
            result.abortReason = this.abortController.signal.reason?.toString();
            return result;
        }
    }

    /**
     * @param {SlashCommandExecutor} executor
     * @param {NamedArguments} args
     */
    async substituteNamedArguments(executor, args) {
        /**
         * Handles the assignment of named arguments, considering if they accept multiple values
         * @param {string} name The name of the argument, as defined for the command execution
         * @param {UnnamedArguments} value The value to be assigned
         */
        const assign = (name, value) => {
            // If an array is supposed to be assigned, assign it one by one
            if (Array.isArray(value)) {
                for (const val of value) {
                    assign(name, val);
                }
                return;
            }

            const definition = executor.command?.namedArgumentList.find((x) => x.name == name);

            if (typeof value === 'string') value = unescapeBraces(value);

            if (definition?.acceptsMultiple) {
                const previous = args[name];
                if (Array.isArray(previous)) previous.push(value);
                else args[name] = previous === undefined ? [value] : [previous, value];
            } else {
                args[name] !== undefined && console.debug(`Named argument assigned multiple times: ${name}`);
                args[name] = value;
            }
        };

        // substitute named arguments
        for (const arg of executor.namedArgumentList) {
            if (arg.value instanceof SlashCommandClosure) {
                /**@type {SlashCommandClosure}*/
                const closure = arg.value;
                closure.scope.parent = this.scope;
                closure.breakController = this.breakController;
                if (this.debugController && !closure.debugController) {
                    closure.debugController = this.debugController;
                }
                if (closure.executeNow) {
                    assign(arg.name, (await closure.execute()).pipe ?? '');
                } else {
                    assign(arg.name, closure);
                }
            } else {
                assign(arg.name, this.substituteParams(arg.value));
            }
        }
    }

    /**
     * @param {SlashCommandExecutor} executor
     * @param {boolean} isFirst
     * @param {NamedArguments} args
     * @returns {Promise<UnnamedArguments>}
     */
    async substituteUnnamedArgument(executor, isFirst, args) {
        let value;
        // substitute unnamed argument
        if (executor.unnamedArgumentList.length == 0) {
            if (!isFirst && executor.injectPipe) {
                value = this.scope.pipe;
                args._hasUnnamedArgument = this.scope.pipe !== null && this.scope.pipe !== undefined;
            }
        } else {
            value = [];
            for (let i = 0; i < executor.unnamedArgumentList.length; i++) {
                /** @type {UnnamedArguments | undefined} */
                let v = executor.unnamedArgumentList[i].value;
                if (v instanceof SlashCommandClosure) {
                    /**@type {SlashCommandClosure}*/
                    const closure = v;
                    closure.scope.parent = this.scope;
                    closure.breakController = this.breakController;
                    if (this.debugController && !closure.debugController) {
                        closure.debugController = this.debugController;
                    }
                    if (closure.executeNow) {
                        v = (await closure.execute()).pipe;
                    } else {
                        v = closure;
                    }
                } else {
                    v = this.substituteParams(v);
                }
                value[i] = v;
            }
            if (!executor.command?.splitUnnamedArgument) {
                if (value.length == 1) {
                    value = value[0];
                } else if (!value.find((it) => it instanceof SlashCommandClosure)) {
                    value = value.join('');
                }
            }
        }
        // Unescape only literal parts; a closure is evaluated by the receiving command.
        if (typeof value === 'string') value = unescapeBraces(value);
        else if (Array.isArray(value)) value = value.map((v) => (typeof v === 'string' ? unescapeBraces(v) : v));
        value ??= '';

        // Make sure that if unnamed args are split, it should always return an array
        if (executor.command?.splitUnnamedArgument && !Array.isArray(value)) {
            value = [value];
        }

        // Preserve the original argument boundaries, including mixed text and macro closures.
        return /** @type {UnnamedArguments} */ (value);
    }

    /**
     * Auto-fixes the pipe if it is not a valid result for STscript.
     * @param {SlashCommand} command Command being executed
     */
    #lintPipe(command) {
        if (this.scope.pipe === undefined || this.scope.pipe === null) {
            console.warn(`/${command.name} returned undefined or null. Auto-fixing to empty string.`);
            this.scope.pipe = '';
        } else if (!(typeof this.scope.pipe == 'string' || this.scope.pipe instanceof SlashCommandClosure)) {
            console.warn(
                `/${command.name} returned illegal type (${typeof this.scope.pipe} - ${this.scope.pipe.constructor?.name ?? ''}). Auto-fixing to stringified JSON.`,
            );
            this.scope.pipe = JSON.stringify(this.scope.pipe) ?? '';
        }
    }
}
