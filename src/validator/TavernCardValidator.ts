const V1_FIELDS = ['name', 'description', 'personality', 'scenario', 'first_mes', 'mes_example'];

/**
 * Validates the data structure of character cards.
 * Supported specs: V1, V2, V3
 * Up to: 8083fb3
 * @link https://github.com/malfoyslastname/character-card-spec-v2
 */
export class TavernCardValidator {
    #lastValidationError: string | null = null;

    card: Record<string, unknown>;

    constructor(card: Record<string, unknown>) {
        this.card = card;
    }

    /** Field that caused the validation to fail */
    get lastValidationError(): null | string {
        return this.#lastValidationError;
    }

    /** Returns the first matching specification version, or false if none matches. */
    validate(): 1 | 2 | 3 | false {
        this.#lastValidationError = null;

        if (this.validateV1()) {
            return 1;
        }

        if (this.validateV2()) {
            return 2;
        }

        if (this.validateV3()) {
            return 3;
        }

        return false;
    }

    #hasFields(value: unknown, fields: string[], prefix = ''): value is Record<string, unknown> {
        for (const field of fields) {
            if (typeof value !== 'object' || value === null || !Object.hasOwn(value, field)) {
                this.#lastValidationError = prefix + field;
                return false;
            }
        }
        return true;
    }

    validateV1() {
        return this.#hasFields(this.card, V1_FIELDS);
    }

    validateV2() {
        return this.#validateSpecV2() && this.#validateSpecVersionV2() && this.#validateDataV2();
    }

    validateV3() {
        return this.#validateSpecV3() && this.#validateSpecVersionV3() && this.#validateDataV3();
    }

    #validateSpecV2() {
        if (this.card.spec !== 'chara_card_v2') {
            this.#lastValidationError = 'spec';
            return false;
        }
        return true;
    }

    #validateSpecVersionV2() {
        if (this.card.spec_version !== '2.0') {
            this.#lastValidationError = 'spec_version';
            return false;
        }
        return true;
    }

    #validateDataV2() {
        const data = this.card.data;

        if (!data) {
            this.#lastValidationError = 'No tavern card data found';
            return false;
        }

        const requiredFields = [
            ...V1_FIELDS,
            'creator_notes',
            'system_prompt',
            'post_history_instructions',
            'alternate_greetings',
            'tags',
            'creator',
            'character_version',
            'extensions',
        ];
        return (
            this.#hasFields(data, requiredFields, 'data.') &&
            Array.isArray(data.alternate_greetings) &&
            Array.isArray(data.tags) &&
            typeof data.extensions === 'object' &&
            this.#validateCharacterBookV2(data.character_book)
        );
    }

    #validateCharacterBookV2(characterBook: unknown) {
        if (!characterBook) return true;
        return (
            this.#hasFields(characterBook, ['extensions', 'entries'], 'data.character_book.') &&
            Array.isArray(characterBook.entries) &&
            typeof characterBook.extensions === 'object'
        );
    }

    #validateSpecV3() {
        if (this.card.spec !== 'chara_card_v3') {
            this.#lastValidationError = 'spec';
            return false;
        }
        return true;
    }

    #validateSpecVersionV3() {
        if (Number(this.card.spec_version) < 3.0 || Number(this.card.spec_version) >= 4.0) {
            this.#lastValidationError = 'spec_version';
            return false;
        }
        return true;
    }

    #validateDataV3() {
        const data = this.card.data;

        if (!data || typeof data !== 'object') {
            this.#lastValidationError = 'No tavern card data found';
            return false;
        }

        return true;
    }
}
