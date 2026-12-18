// Type-checks the tests and the test configs, which must have no errors.
// The tests import browser modules, whose own errors are left to typecheck-browser.js, and server modules,
// which typecheck:server checks with its stricter settings: only errors in the tests themselves count here.
import { getTypeErrors } from './tsc-errors.js';

const OWN_FILES = /^(tests\/|playwright\.config\.js|vitest\.config\.js|vitest\.contract\.config\.js)/;

const { errors, failure } = getTypeErrors('tests/jsconfig.json');
const ownErrors = errors.filter((line) => OWN_FILES.test(line));
if (failure || ownErrors.length > 0) {
    console.error(failure ?? [...ownErrors, `Test type errors: ${ownErrors.length}.`].join('\n'));
    // Set the code instead of calling process.exit(), which can cut off output still being written to a pipe.
    process.exitCode = 1;
} else {
    console.info('Test type errors: 0.');
}
