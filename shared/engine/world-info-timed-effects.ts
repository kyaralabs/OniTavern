/** The entry that triggered the scan */
export type WIScanEntry = {
    /** The depth of the scan */
    scanDepth?: number | null;
    /** If the scan is case sensitive */
    caseSensitive?: boolean | null;
    /** If the scan should match whole words */
    matchWholeWords?: boolean | null;
    /** If the scan should use group scoring */
    useGroupScoring?: boolean | null;
    /** If the scan should match against the persona description */
    matchPersonaDescription?: boolean;
    /** If the scan should match against the character description */
    matchCharacterDescription?: boolean;
    /** If the scan should match against the character personality */
    matchCharacterPersonality?: boolean;
    /** If the scan should match against the character depth prompt */
    matchCharacterDepthPrompt?: boolean;
    /** If the scan should match against the character scenario */
    matchScenario?: boolean;
    /** If the scan should match against the creator notes */
    matchCreatorNotes?: boolean;
    /** The UID of the entry that triggered the scan */
    uid?: number;
    /** The world info book of origin of the entry */
    world?: string;
    /** The primary keys to scan for */
    key?: string[];
    /** The secondary keys to scan for */
    keysecondary?: string[];
    /** The logic to use for selective activation */
    selectiveLogic?: number;
    /** The sticky value of the entry */
    sticky?: number;
    /** The cooldown of the entry */
    cooldown?: number;
    /** The delay of the entry */
    delay?: number;
    /** Array of decorators for the entry */
    decorators?: string[];
    /** The hash of the entry */
    hash?: number;
};

/** Timed effect for world info */
export type WITimedEffect = {
    /** Slash commands can use an entry before the scan hashes it. */
    hash: number | undefined;
    /** The chat index where the effect starts */
    start: number;
    /** The chat index where the effect ends */
    end: number;
    /** The protected effect can't be removed if the chat does not advance */
    protected: boolean;
};

export type WorldInfoMetadata = {
    timedWorldInfo?: Record<string, Record<string, WITimedEffect>>;
    [key: string]: unknown;
};

/** Type of timed effect */
export type TimedEffectType = 'sticky' | 'cooldown' | 'delay';

/**
 * Represents a timed effects manager for World Info.
 */
export class WorldInfoTimedEffects {
    #getMetadata;

    /** Array of chat messages. */
    #chat: string[] = [];

    /** Array of entries. */
    #entries: WIScanEntry[] = [];

    /** Is this a dry run? */
    #isDryRun: boolean = false;

    /** Buffer for active timed effects. */
    #buffer: Record<TimedEffectType, WIScanEntry[]> = {
        sticky: [],
        cooldown: [],
        delay: [],
    };

    /** Callbacks for effect types ending. */
    #onEnded: Record<TimedEffectType, (entry: WIScanEntry) => void> = {
        /**
         * Callback for when a sticky entry ends.
         * Sets an entry on cooldown immediately if it has a cooldown.
         * @param entry Entry that ended sticky
         */
        sticky: (entry: WIScanEntry) => {
            if (!entry.cooldown) {
                return;
            }

            const key = this.#getEntryKey(entry);
            const effect = this.#getEntryTimedEffect('cooldown', entry, true);
            this.#getMetadata().timedWorldInfo.cooldown[key] = effect;
            console.log(
                `[WI] Adding cooldown entry ${key} on ended sticky: start=${effect.start}, end=${effect.end}, protected=${effect.protected}`,
            );
            // Set the cooldown immediately for this evaluation
            this.#buffer.cooldown.push(entry);
        },

        /**
         * Callback for when a cooldown entry ends.
         * No-op, essentially.
         * @param entry Entry that ended cooldown
         */
        cooldown: (entry: WIScanEntry) => {
            console.debug('[WI] Cooldown ended for entry', entry.uid);
        },

        delay: () => {},
    };

    /**
     * Initialize the timed effects with the given messages.
     * @param chat Array of chat messages
     * @param entries Array of entries
     * @param getMetadata Read the active chat at the point of each metadata operation.
     * @param isDryRun Whether the operation is a dry run
     */
    constructor(
        chat: string[],
        entries: WIScanEntry[],
        getMetadata: () => WorldInfoMetadata,
        isDryRun: boolean = false,
    ) {
        // The constructor initializes timedWorldInfo. Keep the getter live for slash commands.
        this.#getMetadata = getMetadata as () => Required<WorldInfoMetadata>;
        this.#chat = chat;
        this.#entries = entries;
        this.#isDryRun = isDryRun;
        this.#ensureChatMetadata();
    }

    /**
     * Verify correct structure of chat metadata.
     */
    #ensureChatMetadata() {
        if (!this.#getMetadata().timedWorldInfo) {
            this.#getMetadata().timedWorldInfo = {};
        }

        ['sticky', 'cooldown'].forEach((type) => {
            // Ensure the property exists and is an object
            if (
                !this.#getMetadata().timedWorldInfo[type] ||
                typeof this.#getMetadata().timedWorldInfo[type] !== 'object'
            ) {
                this.#getMetadata().timedWorldInfo[type] = {};
            }

            // Clean up invalid entries
            Object.entries(this.#getMetadata().timedWorldInfo[type]).forEach(([key, value]) => {
                if (!value || typeof value !== 'object') {
                    delete this.#getMetadata().timedWorldInfo[type][key];
                }
            });
        });
    }

    /**
     * Gets a unique-ish key for a WI entry.
     * @param entry WI entry
     * @returns String key for the entry
     */
    #getEntryKey(entry: WIScanEntry): string {
        return `${entry.world}.${entry.uid}`;
    }

    /**
     * Gets a timed effect for a WI entry.
     * @param type Type of timed effect
     * @param entry WI entry
     * @param isProtected If the effect should be protected
     * @returns Timed effect for the entry
     */
    #getEntryTimedEffect(type: TimedEffectType, entry: WIScanEntry, isProtected: boolean): WITimedEffect {
        return {
            hash: entry.hash,
            start: this.#chat.length,
            end: this.#chat.length + Number(entry[type]),
            protected: !!isProtected,
        };
    }

    /**
     * Processes entries for a given type of timed effect.
     * @param type Identifier for the type of timed effect
     * @param buffer Buffer to store the entries
     * @param onEnded Callback for when a timed effect ends
     */
    #checkTimedEffectOfType(type: TimedEffectType, buffer: WIScanEntry[], onEnded: (entry: WIScanEntry) => void) {
        const effects: [string, WITimedEffect][] = Object.entries(this.#getMetadata().timedWorldInfo[type]);
        for (const [key, value] of effects) {
            console.log(`[WI] Processing ${type} entry ${key}`, value);
            const entry = this.#entries.find((x) => String(x.hash) === String(value.hash));

            if (this.#chat.length <= Number(value.start) && !value.protected) {
                console.log(`[WI] Removing ${type} entry ${key} from timedWorldInfo: chat not advanced`, value);
                delete this.#getMetadata().timedWorldInfo[type][key];
                continue;
            }

            // Missing entries (they could be from another character's lorebook)
            if (!entry) {
                if (this.#chat.length >= Number(value.end)) {
                    console.log(
                        `[WI] Removing ${type} entry from timedWorldInfo: entry not found and interval passed`,
                        entry,
                    );
                    delete this.#getMetadata().timedWorldInfo[type][key];
                }
                continue;
            }

            // Ignore invalid entries (not configured for timed effects)
            if (!entry[type]) {
                console.log(`[WI] Removing ${type} entry from timedWorldInfo: entry not ${type}`, entry);
                delete this.#getMetadata().timedWorldInfo[type][key];
                continue;
            }

            if (this.#chat.length >= Number(value.end)) {
                console.log(`[WI] Removing ${type} entry from timedWorldInfo: ${type} interval passed`, entry);
                delete this.#getMetadata().timedWorldInfo[type][key];
                if (typeof onEnded === 'function') {
                    onEnded(entry);
                }
                continue;
            }

            buffer.push(entry);
            console.log(`[WI] Timed effect "${type}" applied to entry`, entry);
        }
    }

    /**
     * Processes entries for the "delay" timed effect.
     * @param buffer Buffer to store the entries
     */
    #checkDelayEffect(buffer: WIScanEntry[]) {
        for (const entry of this.#entries) {
            if (!entry.delay) {
                continue;
            }

            if (this.#chat.length < entry.delay) {
                buffer.push(entry);
                console.log('[WI] Timed effect "delay" applied to entry', entry);
            }
        }
    }

    /**
     * Checks for timed effects on chat messages.
     */
    checkTimedEffects() {
        if (!this.#isDryRun) {
            this.#checkTimedEffectOfType('sticky', this.#buffer.sticky, this.#onEnded.sticky);
            this.#checkTimedEffectOfType('cooldown', this.#buffer.cooldown, this.#onEnded.cooldown);
        }
        this.#checkDelayEffect(this.#buffer.delay);
    }

    /**
     * Gets raw timed effect metadatum for a WI entry.
     * @param type Type of timed effect
     * @param entry WI entry
     * @returns Timed effect for the entry
     */
    getEffectMetadata(type: TimedEffectType, entry: WIScanEntry): WITimedEffect | null | undefined {
        if (!this.isValidEffectType(type)) {
            return null;
        }

        const key = this.#getEntryKey(entry);
        return this.#getMetadata().timedWorldInfo[type][key];
    }

    /**
     * Sets a timed effect for a WI entry.
     * @param type Type of timed effect
     * @param entry WI entry to check
     */
    #setTimedEffectOfType(type: TimedEffectType, entry: WIScanEntry) {
        // Skip if entry does not have the type (sticky or cooldown)
        if (!entry[type]) {
            return;
        }

        const key = this.#getEntryKey(entry);

        if (!this.#getMetadata().timedWorldInfo[type][key]) {
            const effect = this.#getEntryTimedEffect(type, entry, false);
            this.#getMetadata().timedWorldInfo[type][key] = effect;

            console.log(
                `[WI] Adding ${type} entry ${key}: start=${effect.start}, end=${effect.end}, protected=${effect.protected}`,
            );
        }
    }

    /**
     * Sets timed effects on chat messages.
     * @param activatedEntries Entries that were activated
     */
    setTimedEffects(activatedEntries: WIScanEntry[]) {
        if (this.#isDryRun) return;
        for (const entry of activatedEntries) {
            this.#setTimedEffectOfType('sticky', entry);
            this.#setTimedEffectOfType('cooldown', entry);
        }
    }

    /**
     * Force set a timed effect for a WI entry.
     * @param type Type of timed effect
     * @param entry WI entry
     * @param newState The state of the effect
     */
    setTimedEffect(type: TimedEffectType, entry: WIScanEntry, newState: boolean) {
        if (!this.isValidEffectType(type)) {
            return;
        }
        if (this.#isDryRun && type !== 'delay') {
            return;
        }

        const key = this.#getEntryKey(entry);
        delete this.#getMetadata().timedWorldInfo[type][key];

        if (newState) {
            const effect = this.#getEntryTimedEffect(type, entry, false);
            this.#getMetadata().timedWorldInfo[type][key] = effect;
            console.log(
                `[WI] Adding ${type} entry ${key}: start=${effect.start}, end=${effect.end}, protected=${effect.protected}`,
            );
        }
    }

    /**
     * Check if the string is a valid timed effect type.
     * @param type Name of the timed effect
     * @returns Is recognized type
     */
    isValidEffectType(type: string): boolean {
        return typeof type === 'string' && ['sticky', 'cooldown', 'delay'].includes(type.trim().toLowerCase());
    }

    /**
     * Check if the current entry is sticky activated.
     * @param type Type of timed effect
     * @param entry WI entry to check
     * @returns True if the entry is active
     */
    isEffectActive(type: TimedEffectType, entry: WIScanEntry): boolean {
        if (!this.isValidEffectType(type)) {
            return false;
        }

        return this.#buffer[type]?.some((x) => x.hash === entry.hash) ?? false;
    }

    /**
     * Clean-up previously set timed effects.
     */
    cleanUp() {
        for (const buffer of Object.values(this.#buffer)) {
            buffer.splice(0, buffer.length);
        }
    }
}
