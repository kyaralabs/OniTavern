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
];
