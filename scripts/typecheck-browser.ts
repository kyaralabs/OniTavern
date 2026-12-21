// Type-checks the browser code in public/ and fails if it has more errors than the ceiling.
// The browser code is not clean yet, so this only stops the count from going up.
// When you fix errors, lower the ceiling to the count this script prints.
import { getTypeErrors } from './tsc-errors.ts';

const BROWSER_ERROR_CEILING = 923;

/**
 * Runs tsc on the browser code and compares its error count with the ceiling.
 * Returns the reason the check failed, or null if it passed.
 */
function check(): string | null {
    const { errors: allErrors, failure } = getTypeErrors('public/jsconfig.json');
    if (failure) {
        return failure;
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
        console.info(`Lower BROWSER_ERROR_CEILING in scripts/typecheck-browser.ts to ${errors.length}.`);
    }
    return null;
}

const failure = check();
if (failure) {
    console.error(failure);
    // Set the code instead of calling process.exit(), which can cut off output still being written to a pipe.
    process.exitCode = 1;
}
