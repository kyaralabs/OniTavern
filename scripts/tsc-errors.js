import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

/**
 * Runs tsc on a project and returns its type errors, one line each, as `path(line,col): error TSxxxx: message`.
 * @param {string} project Path to the jsconfig.json
 * @returns {{ errors: string[], failure: string|null }} The errors, or why tsc could not check the project
 */
export function getTypeErrors(project) {
    const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    const result = spawnSync(process.execPath, [tsc, '-p', project, '--noEmit', '--pretty', 'false'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });

    // tsc exits with 0 when clean and 1 or 2 when it reports errors; anything else means it did not run.
    if (result.error || ![0, 1, 2].includes(result.status ?? -1)) {
        return { errors: [], failure: String(result.error ?? result.stderr) };
    }

    const allErrors = result.stdout.split('\n').filter((line) => /error TS\d+:/.test(line));
    if (result.status !== 0 && allErrors.length === 0) {
        return {
            errors: [],
            failure: `tsc exited with status ${result.status} without reporting errors.\n${result.stdout}${result.stderr}`,
        };
    }
    // Config and setup errors (no file position, in a .json file, or TS5xxx) make the count meaningless.
    const setupErrors = allErrors.filter(
        (line) => !/^\S.*\(\d+,\d+\): error TS/.test(line) || /\.json\(\d+,\d+\)|error TS5\d{3}:/.test(line),
    );
    if (setupErrors.length > 0) {
        return { errors: [], failure: setupErrors.join('\n') };
    }

    return { errors: allErrors, failure: null };
}
