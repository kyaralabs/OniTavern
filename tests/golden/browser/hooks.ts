// Wrap only the probe bundle. The app supplies real generation inputs, including
// the prompt manager, lore, tokenizer, regex, macros and history.
import { prepareGeneration as prepare } from '../../../shared/engine/generation.ts';
export { createRawPrompt, continuationPrefix } from '../../../shared/engine/generation.ts';
let inspect: (...args: Parameters<typeof prepare>) => void;
export function observe(listener: typeof inspect) {
    inspect = listener;
}
export function prepareGeneration(...args: Parameters<typeof prepare>) {
    inspect?.(...args);
    return prepare(...args);
}
