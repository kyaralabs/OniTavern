import fs from 'node:fs';
import path from 'node:path';

import { sync as writeFileAtomicSync } from 'write-file-atomic';

/** List by extension alone. World Info also lists upper-case extensions and unreadable entries. */
export function listJsonFiles(directory: string, { ignoreCase = false } = {}) {
    return fs.readdirSync(directory).filter((file) => {
        const extension = path.extname(file);
        return (ignoreCase ? extension.toLowerCase() : extension) === '.json';
    });
}

function readFile(filename: string) {
    const text = fs.readFileSync(filename, 'utf8');
    const value: unknown = JSON.parse(text);
    return { text, value };
}

/** A missing file is distinct from a file containing JSON null. Invalid JSON throws. */
export function readJsonFile(filename: string): unknown {
    return fs.existsSync(filename) ? readFile(filename).value : undefined;
}

/** Skip unreadable entries in a listing. Presets need the original text as well as a valid parse. */
export function* readJsonFiles(directory: string, files: string[], onInvalid?: (file: string) => void) {
    for (const file of files) {
        try {
            yield { file, ...readFile(path.join(directory, file)) };
        } catch {
            onInvalid?.(file);
        }
    }
}

export function replaceJsonFile(filename: string, value: unknown) {
    replaceJsonText(filename, JSON.stringify(value, null, 4));
}

/** Imports already have validated JSON text. Keep their formatting. */
export function replaceJsonText(filename: string, text: string) {
    writeFileAtomicSync(filename, text, 'utf8');
}

export function removeJsonFile(filename: string): boolean {
    if (!fs.existsSync(filename)) return false;
    fs.unlinkSync(filename);
    return true;
}
