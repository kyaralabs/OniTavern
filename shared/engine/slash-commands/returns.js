/**
 * @typedef {(target: 'popup' | 'chat' | 'toast', text: string, html: boolean) => Promise<void>} CommandOutput
 */

/**
 * @param {string} type
 * @param {unknown} value Original value for object and console results.
 * @param {string} text Formatted result for display or the pipe.
 * @param {CommandOutput} output
 */
export async function returnCommandValue(type, value, text, output) {
    switch (type) {
        case 'pipe':
            return text ?? '';
        case 'object':
            return JSON.stringify(value);
        case 'console':
            console.info(value);
            return '';
        case 'none':
            return '';
        case 'popup-html':
        case 'popup-text':
        case 'chat-text':
        case 'chat-html':
        case 'toast-text':
        case 'toast-html':
            await output(
                type.startsWith('popup') ? 'popup' : type.startsWith('chat') ? 'chat' : 'toast',
                text,
                type.endsWith('html'),
            );
            return '';
        default:
            throw new Error('Unknown return type: ' + type);
    }
}
