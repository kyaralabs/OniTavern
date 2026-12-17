// Type-checks the browser code in public/ and fails if it has more errors than the ceiling.
// The browser code is not clean yet, so this only stops the count from going up.
// When you fix errors, lower the ceiling to the count this script prints.
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const BROWSER_ERROR_CEILING = 3740;

/**
 * Runs tsc on the browser code and compares its error count with the ceiling.
 * @returns {string|null} Why the check failed, or null if it passed
 */
function check() {
    const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
    const result = spawnSync(process.execPath, [tsc, '-p', 'public/jsconfig.json', '--noEmit', '--pretty', 'false'], {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });

    // tsc exits with 0 when clean and 1 or 2 when it reports errors; anything else means it did not run.
    if (result.error || ![0, 1, 2].includes(result.status ?? -1)) {
        return String(result.error ?? result.stderr);
    }

    const allErrors = result.stdout.split('\n').filter((line) => /error TS\d+:/.test(line));
    if (result.status !== 0 && allErrors.length === 0) {
        return `tsc exited with status ${result.status} without reporting errors.\n${result.stdout}${result.stderr}`;
    }
    // Config and setup errors (no file position, in a .json file, or TS5xxx) make the count meaningless.
    const setupErrors = allErrors.filter(
        (line) => !/^\S.*\(\d+,\d+\): error TS/.test(line) || /\.json\(\d+,\d+\)|error TS5\d{3}:/.test(line),
    );
    if (setupErrors.length > 0) {
        return setupErrors.join('\n');
    }

    // The browser code imports some server files and npm packages. Their errors here come from checking
    // them with browser settings: the server check covers src/, and node_modules/ is not ours.
    const errors = allErrors.filter((line) => line.startsWith('public/'));
    const summary = `Browser type errors: ${errors.length}, ceiling ${BROWSER_ERROR_CEILING}.`;

    if (errors.length > BROWSER_ERROR_CEILING) {
        return [...errors, summary, 'The count went up: compare with the output on the release branch.'].join('\n');
    }

    console.info(summary);
    if (errors.length < BROWSER_ERROR_CEILING) {
        console.info(`Lower BROWSER_ERROR_CEILING in scripts/typecheck-browser.js to ${errors.length}.`);
    }
    return null;
}

const failure = check();
if (failure) {
    console.error(failure);
    // Set the code instead of calling process.exit(), which can cut off output still being written to a pipe.
    process.exitCode = 1;
}
