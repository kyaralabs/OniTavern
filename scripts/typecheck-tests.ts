// Each project owns its own files. The browser and server checks cover imported application modules.
import { getTypeErrors } from './tsc-errors.ts';

const strict = getTypeErrors('tests/tsconfig.json');
const legacy = getTypeErrors('tests/jsconfig.json');
const failure = strict.failure ?? legacy.failure;
const ownErrors = [
    ...strict.errors.filter((line) => /^(tests\/.*|playwright\.config|vitest(?:\.contract)?\.config)\.ts\(/.test(line)),
    ...legacy.errors.filter((line) => /^tests\/.*\.js\(/.test(line)),
];
if (failure || ownErrors.length > 0) {
    console.error(failure ?? [...ownErrors, `Test type errors: ${ownErrors.length}.`].join('\n'));
    // Set the code instead of calling process.exit(), which can cut off output still being written to a pipe.
    process.exitCode = 1;
} else {
    console.info('Test type errors: 0.');
}
