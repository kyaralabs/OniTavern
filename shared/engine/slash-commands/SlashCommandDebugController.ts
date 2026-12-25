import type { NamedArguments, UnnamedArguments } from './SlashCommand.ts';
import type { SlashCommandClosure } from './SlashCommandClosure.ts';
import type { SlashCommandExecutor } from './SlashCommandExecutor.ts';

export class SlashCommandDebugController {
    stack: SlashCommandClosure[] = [];
    cmdStack: SlashCommandExecutor[] = [];
    stepStack: boolean[] = [];
    isStepping: boolean = false;
    isSteppingInto: boolean = false;
    isSteppingOut: boolean = false;

    namedArguments: NamedArguments | undefined;
    unnamedArguments: UnnamedArguments | undefined;

    continuePromise: Promise<boolean> | null = null;
    continueResolver: ((step: boolean) => void) | undefined;

    onBreakPoint: ((closure: SlashCommandClosure, executor: SlashCommandExecutor) => Promise<boolean>) | undefined;

    testStepping(closure: SlashCommandClosure) {
        return this.stepStack[this.stack.indexOf(closure)];
    }

    down(closure: SlashCommandClosure) {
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

    setExecutor(executor: SlashCommandExecutor) {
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

    async awaitBreakPoint(closure: SlashCommandClosure, executor: SlashCommandExecutor) {
        this.isStepping = (await this.onBreakPoint?.(closure, executor)) ?? false;
        return this.isStepping;
    }
}
