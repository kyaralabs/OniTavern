/**
 * The differences between the reference server and the working tree that were decided, each with its reason. A
 * contract test fails on any difference that is not listed here.
 *
 * An entry names the routes it is for and settles the difference: `settle` gets what both servers answered and
 * makes the two equal where they differ in the accepted way, and only there. What a user or a host can notice is
 * also in `.github/INCOMPATIBILITIES.md`.
 *
 * The list is emptied when `reference.json` moves to a commit that has the changes.
 *
 * @typedef {object} AcceptedDifference
 * @property {string} reason Why the working tree answers differently, and who decided
 * @property {RegExp} routes Matches the requests it is for, written as `POST /api/characters/rename`
 * @property {(reference: import('./util/describe.js').Description, candidate: import('./util/describe.js').Description) => void} settle
 * Changes the two descriptions so that the accepted difference is gone
 */

/** The page that Express writes for an error, around what it says of the error. */
const ERROR_PAGE =
    /^<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error<\/title>\n<\/head>\n<body>\n<pre>([^]*)<\/pre>\n<\/body>\n<\/html>\n$/;

/** @type {AcceptedDifference[]} */
export const ACCEPTED_DIFFERENCES = [
    {
        reason:
            'The page for an error held the message and the stack of the error, with paths of the server, unless ' +
            'NODE_ENV was production. It now holds the name of the status, whatever NODE_ENV is. Decided with the ' +
            'plan of the move to Hono (fix on Express first).',
        routes: /./,
        settle(reference, candidate) {
            const [before, after] = [reference, candidate].map((answer) => ERROR_PAGE.exec(answer.body?.text ?? ''));
            // Only where the page of the candidate says the name of its status and that of the reference said
            // something else of an error. The page for a path that is not there (`Cannot POST /x`) has not changed.
            if (
                before &&
                after &&
                candidate.status === reference.status &&
                after[1] === candidate.statusText &&
                before[1] !== after[1] &&
                !before[1].startsWith('Cannot ')
            ) {
                reference.body = candidate.body;
                reference.headers['content-length'] = candidate.headers['content-length'];
            }
        },
    },
    {
        reason:
            'A handler that failed after an `await` answered nothing and stopped the server. Its failure now goes ' +
            'where an error thrown by a handler goes: the answer is 500 and the server goes on. Decided with the ' +
            'plan of the move to Hono (fix on Express first).',
        routes: /./,
        settle(reference, candidate) {
            const page = ERROR_PAGE.exec(candidate.body?.text ?? '');
            // Only where the reference stopped before it answered anything, and the candidate answered the whole
            // page.
            const stopped = reference.crashed && reference.status === undefined;
            const answered = candidate.status === 500 && !candidate.crashed && !candidate.failed;
            if (stopped && answered && page?.[1] === 'Internal Server Error') {
                Object.keys(reference).forEach((key) => delete reference[/** @type {keyof typeof reference} */ (key)]);
                Object.assign(reference, structuredClone(candidate));
            }
        },
    },
    {
        reason:
            'The path of a user file was decoded twice. A file with `%` in its name answered 500 or was not found, ' +
            'and an address that was encoded twice found the file. The path is now decoded once. Decided with the ' +
            'plan of the move to Hono (fix on Express first).',
        // The files `100%.png` and `a%20b.png`, and `Old Tom.png` at an address that is encoded twice.
        routes: /^GET \/characters\/(100%25|a%2520b|Old%2520Tom)\.png$/,
        settle(reference, candidate) {
            if (['500 200', '404 200', '200 404'].includes(`${reference.status} ${candidate.status}`)) {
                Object.keys(reference).forEach((key) => delete reference[/** @type {keyof typeof reference} */ (key)]);
                Object.assign(reference, structuredClone(candidate));
            }
        },
    },
    {
        reason:
            'When the settings could not be written, the answer was 200 with the error in it, paths of the server ' +
            'included, and the browser took the settings as saved. The answer is now 500, which the browser shows ' +
            'as a failure. Decided with the plan of the move to Hono (fix on Express first).',
        routes: /^POST \/api\/settings\/save$/,
        settle(reference, candidate) {
            // Only where the reference answered with an error of the file system, and the candidate with no more
            // than the name of the status.
            const plain = candidate.status === 500 && candidate.body?.text === 'Internal Server Error';
            if (reference.status === 200 && reference.body?.json?.syscall && plain) {
                Object.keys(reference).forEach((key) => delete reference[/** @type {keyof typeof reference} */ (key)]);
                Object.assign(reference, structuredClone(candidate));
            }
        },
    },
    {
        reason:
            'A body was read, up to 500 MB of it, before the server looked whether the visitor may ask at all. It ' +
            'is now read after the checks of the password, of the two whitelists and of the CSRF token. So a ' +
            'visitor who is refused gets the refusal also when the body cannot be read, where the answer was 400. ' +
            'Decided by the user with the plan of the move to Hono (decision 2).',
        routes: /^POST \/api\/settings\/get$/,
        settle(reference, candidate) {
            // Only where the reference refused the body because it is not JSON.
            const unsound = ERROR_PAGE.exec(reference.body?.text ?? '')?.[1].startsWith('SyntaxError');
            if (unsound && ['400 401', '400 403'].includes(`${reference.status} ${candidate.status}`)) {
                Object.keys(reference).forEach((key) => delete reference[/** @type {keyof typeof reference} */ (key)]);
                Object.assign(reference, structuredClone(candidate));
            }
        },
    },
    {
        reason:
            'For the same reason, the answer to a body that cannot be read comes after the CORS headers are set, ' +
            'so it names `Origin` in `Vary` as every other answer does.',
        routes: /./,
        settle(reference, candidate) {
            const refusedBody =
                [400, 413, 415].includes(Number(candidate.status)) && candidate.status === reference.status;
            const [before, after] = [reference, candidate].map((answer) => answer.headers?.vary?.join());
            if (refusedBody && before === 'Accept-Encoding' && after === 'Origin, Accept-Encoding') {
                reference.headers.vary = structuredClone(candidate.headers.vary);
            }
        },
    },
    {
        reason:
            'When a provider closed its connection in the middle of a streamed reply, the answer to the visitor ' +
            'stayed open for ever. It is now cut, so the browser stops waiting and keeps what had come. Decided ' +
            'with the plan of the move to Hono (fix on Express first).',
        routes: /^POST \/api\/backends\/chat-completions\/generate$/,
        settle(reference, candidate) {
            if (reference.failed === 'TIMEOUT' && candidate.failed === 'ECONNRESET') {
                reference.failed = candidate.failed;
            }
        },
    },
];
