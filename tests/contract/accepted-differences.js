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

/** What stands for it where a body holds a random value: in a description, and in the answers of `routes.contract.js`. */
const MASKED_ETAGS = ['<hash of the body>', '0'];

/** Where the routers that Hono answers are mounted, under `/api/`. Each router that moves is added. */
const MOVED = [
    'avatars',
    'backups',
    'extensions',
    'files',
    'moving-ui',
    'presets',
    'quick-replies',
    'speech',
    'themes',
];

/**
 * Makes the answer of the reference the one of the candidate, where the whole answer is the accepted difference.
 * @param {import('./util/describe.js').Description} reference
 * @param {import('./util/describe.js').Description} candidate
 */
function takeCandidate(reference, candidate) {
    Object.keys(reference).forEach((key) => delete reference[/** @type {keyof typeof reference} */ (key)]);
    Object.assign(reference, structuredClone(candidate));
}

/** @type {AcceptedDifference[]} */
export const ACCEPTED_DIFFERENCES = [
    {
        reason: 'An answer that Hono writes has no ETag. The user decided to drop it for the routes of the API.',
        routes: new RegExp(`^\\w+ /api/+(${MOVED.join('|')})(/|$)`, 'i'),
        settle(reference, candidate) {
            const ofReference = reference.headers?.etag;
            const ofBody =
                ofReference?.length === 1 && (MASKED_ETAGS.includes(ofReference[0]) || BODY_ETAG.test(ofReference[0]));
            if (ofBody && !candidate.headers?.etag) {
                delete reference.headers?.etag;
            }
        },
    },
    {
        reason:
            'It follows from the ETag that is gone: a visitor who asks for an answer only if it changed, with ' +
            '`If-None-Match`, gets the whole answer, where Express answered 304 with no body.',
        routes: new RegExp(`^(GET|HEAD) /api/+(${MOVED.join('|')})(/|$)`, 'i'),
        settle(reference, candidate) {
            if (reference.status === 304 && candidate.status === 200) {
                takeCandidate(reference, candidate);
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
                takeCandidate(reference, candidate);
            }
        },
    },
];
