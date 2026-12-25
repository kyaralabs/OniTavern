export class SlashCommandAbortController extends globalThis.EventTarget {
    signal: SlashCommandAbortSignal;

    constructor() {
        super();
        this.signal = new SlashCommandAbortSignal();
    }
    beforeCommand: ((name?: string) => Promise<void> | void) | undefined;
    abort(reason = 'No reason.', isQuiet = false) {
        this.signal.isQuiet = isQuiet;
        this.signal.aborted = true;
        this.signal.reason = reason;
        this.dispatchEvent(new globalThis.Event('abort'));
    }
    pause(reason = 'No reason.') {
        this.signal.paused = true;
        this.signal.reason = reason;
        this.dispatchEvent(new globalThis.Event('pause'));
    }
    continue(reason = 'No reason.') {
        this.signal.paused = false;
        this.signal.reason = reason;
        this.dispatchEvent(new globalThis.Event('continue'));
    }
}

export class SlashCommandAbortSignal {
    isQuiet: boolean = false;
    paused: boolean = false;
    aborted: boolean = false;
    reason: string | null = null;
}
