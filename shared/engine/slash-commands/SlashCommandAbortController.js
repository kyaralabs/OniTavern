export class SlashCommandAbortController extends globalThis.EventTarget {
    /**@type {SlashCommandAbortSignal}*/ signal;

    constructor() {
        super();
        this.signal = new SlashCommandAbortSignal();
    }
    /** @type {((name?: string) => Promise<void> | void) | undefined} */ beforeCommand;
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
    /**@type {boolean}*/ isQuiet = false;
    /**@type {boolean}*/ paused = false;
    /**@type {boolean}*/ aborted = false;
    /** @type {string | null} */ reason = null;
}
