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

/** The ETag that Express gives a body: its length, then a hash of it. */
const BODY_ETAG = /^W\/"[0-9a-f]+-[A-Za-z0-9+/]{27}"$/;

/** What stands for it in the description of a body that holds a random value. */
const MASKED_ETAG = '<hash of the body>';

/** Where the routers that Hono answers are mounted, under `/api/`. Each router that moves is added. */
const MOVED = ['avatars', 'moving-ui', 'quick-replies', 'themes'];

/** @type {AcceptedDifference[]} */
export const ACCEPTED_DIFFERENCES = [
    {
        reason: 'An answer that Hono writes has no ETag. The user decided to drop it for the routes of the API.',
        routes: new RegExp(`^\\w+ /api/+(${MOVED.join('|')})(/|$)`, 'i'),
        settle(reference, candidate) {
            const ofReference = reference.headers?.etag;
            const ofBody =
                ofReference?.length === 1 && (ofReference[0] === MASKED_ETAG || BODY_ETAG.test(ofReference[0]));
            if (ofBody && !candidate.headers?.etag) {
                delete reference.headers?.etag;
            }
        },
    },
];
