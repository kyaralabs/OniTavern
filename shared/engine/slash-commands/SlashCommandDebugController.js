/** @import { SlashCommandClosure } from './SlashCommandClosure.js' */
/** @import { SlashCommandExecutor } from './SlashCommandExecutor.js' */

export class SlashCommandDebugController {
    /** @type {SlashCommandClosure[]} */ stack = [];
    /** @type {SlashCommandExecutor[]} */ cmdStack = [];
    /** @type {boolean[]} */ stepStack = [];
    /** @type {boolean} */ isStepping = false;
    /** @type {boolean} */ isSteppingInto = false;
    /** @type {boolean} */ isSteppingOut = false;

    /** @type {import('./SlashCommand.js').NamedArguments | undefined} */ namedArguments;
    /** @type {import('./SlashCommand.js').UnnamedArguments | undefined} */ unnamedArguments;

    /** @type {Promise<boolean> | null} */ continuePromise = null;
    /** @type {((step: boolean) => void) | undefined} */ continueResolver;

    /** @type {((closure:SlashCommandClosure, executor:SlashCommandExecutor)=>Promise<boolean>) | undefined} */ onBreakPoint;

    /** @param {SlashCommandClosure} closure */
    testStepping(closure) {
        return this.stepStack[this.stack.indexOf(closure)];
    }

    /** @param {SlashCommandClosure} closure */
    down(closure) {
        this.stack.push(closure);
        if (this.stepStack.length < this.stack.length) {
            this.stepStack.push(this.isSteppingInto);
        }
    }
    up() {
        this.stack.pop();
        while (this.cmdStack.length > this.stack.length) this.cmdStack.pop();
        this.stepStack.pop();
    }

    /** @param {SlashCommandExecutor} executor */
    setExecutor(executor) {
        this.cmdStack[this.stack.length - 1] = executor;
    }

    resume() {
        this.continueResolver?.(false);
        this.continuePromise = null;
        this.stepStack.fill(false);
    }
    step() {
        this.stepStack.fill(true);
        this.continueResolver?.(true);
        this.continuePromise = null;
    }
    stepInto() {
        this.isSteppingInto = true;
        this.stepStack.fill(true);
        this.continueResolver?.(true);
        this.continuePromise = null;
    }
    stepOut() {
        this.isSteppingOut = true;
        this.stepStack[this.stepStack.length - 1] = false;
        this.continueResolver?.(false);
        this.continuePromise = null;
    }

    async awaitContinue() {
        this.continuePromise ??= new Promise((resolve) => {
            this.continueResolver = resolve;
        });
        this.isStepping = await this.continuePromise;
        return this.isStepping;
    }

    /**
     * @param {SlashCommandClosure} closure
     * @param {SlashCommandExecutor} executor
     */
    async awaitBreakPoint(closure, executor) {
        this.isStepping = (await this.onBreakPoint?.(closure, executor)) ?? false;
        return this.isStepping;
    }
}
