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

/**
 * The ETag that `send` gives a file, as it is described: the size of the file, then the time it was changed. The
 * other ETags are the ones that Express gives a body, which a description may replace by a placeholder.
 */
const FILE_ETAG = /^W\/"[0-9a-f]+-<time>"$/;

/** Where the routers that Hono answers are mounted, under `/api/`. Each router that moves is added. */
const MOVED = ['avatars', 'moving-ui', 'quick-replies', 'speech', 'themes'];

/** @type {AcceptedDifference[]} */
export const ACCEPTED_DIFFERENCES = [
    {
        reason: 'An answer that Hono writes has no ETag. The user decided to drop it for the routes of the API.',
        routes: new RegExp(`^\\w+ /api/+(${MOVED.join('|')})(/|$)`, 'i'),
        settle(reference, candidate) {
            const ofReference = reference.headers?.etag;
            if (ofReference?.length === 1 && !FILE_ETAG.test(ofReference[0]) && !candidate.headers?.etag) {
                delete reference.headers?.etag;
            }
        },
    },
    {
        reason:
            'A router that was mounted in another is gone: its routes are routes of the outer one. A doubled ' +
            'slash where it was mounted reached its routes, and reaches no route now. Only a mistake writes one.',
        routes: /^\w+ \/api\/speech\/(elevenlabs|pollinations)\/\//i,
        settle(reference, candidate) {
            if (candidate.status === 404) {
                Object.keys(reference).forEach((key) => delete reference[/** @type {keyof typeof reference} */ (key)]);
                Object.assign(reference, structuredClone(candidate));
            }
        },
    },
];
