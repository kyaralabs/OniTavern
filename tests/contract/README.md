# Contract tests

The contract tests say what the server answers over HTTP, whatever it is built with. They start two servers on
copies of the same data and send both the same requests:

- the **reference**: the commit named in `reference.json`, checked out into `tests/.cache/reference/` with its own
  dependencies;
- the **candidate**: the working tree.

A test fails when the two answer differently, or leave different data behind. So a change to the server that is not
meant to change what it answers, such as moving a router from Express to Hono, is checked request by request against
what the server did before.

```sh
npm run test:contract                                   # all of them, about 30 seconds
npx vitest run --config vitest.contract.config.ts shell # the files whose name matches
```

The first run makes the checkout of the reference commit and installs its dependencies. `git` fetches the commit if
the clone does not hold it.

Until the reference includes the removal of Chat Translation, MovingUI, speech recognition, tokenizers and the old macro engine, `util/reference.ts` removes only the exact retired
blocks from the pinned `default/config.yaml`, `default/content/index.json`, `default/content/settings.json` and the default OpenAI preset before installation is marked
complete. It also sets the pinned new-install avatar shape to portrait (1) instead of circle (0). Other defaults and existing user data still compare in full. The reference uses the same esbuild logical assignment transform for tokenx, resolved from the working tree. On every run it gives both static file
handlers the same `public/lib.js`, `public/index.html`, `public/login.html`, `public/manifest.json`, `public/script.js` and `public/locales/fr-fr.json` from the working tree. This tests how the
servers deliver the files, including their bytes and cache headers, independently of edits to the UI. The reference serves the old interface at `/` and `/login`. The candidate serves it at `/old` and `/old/login`. These pages revalidate by ETag alone. The comparison checks the full HTML with the asset prefix expanded, and the shell tests cover date-only requests separately.

The accepted differences account for the two new performance defaults in generated configuration files and the
request compression flag in settings. The unqualified character list still compares as before. The browser tests
compare the compact list after decoding with the full cards.

## What is compared

- The status and its text, every header, and the body: JSON as a value, anything else by its text or its bytes. A
  picture that the server encodes can be compared by its pixels and its properties instead (`describePicture`).
- Cookies with their attributes. The session cookie is read, so that what it holds is compared too.
- The data folder of each server, after every test, with `tests/util/data-state.ts`.
- The requests each server made to other machines, after every test: see below.

What differs between two servers without being a difference of behaviour is replaced by a placeholder on both sides
before the comparison: dates, the folders and the port of each server, random tokens, signatures. `util/describe.ts`
holds these rules. Add one only for a value that is random or a time, never to make a test pass.

The requests are sent with `node:http`, not `fetch`: `fetch` follows redirects, decompresses bodies and answers a
conditional request from its cache, which would hide what the server sent.

## Checking a router

For a route used by the Svelte interface, add its success status and body to `shared/contracts/responses.ts`.
The typed client accepts only these routes. The contract visitor checks complete candidate replies against the
same schemas after decompression, before masking or settling any differences. Keep a successful request for
each route in `shell.contract.ts`, supplying a fixture when the route needs one.

Put its HTTP cases in `tests/contract/routers/<name>.contract.ts`. Run them with
`npx vitest run --config vitest.contract.config.ts routers/<name>.contract.ts`. Cover successful requests and
refusals. Check the status and the result that proves the handler did its work. For a provider, compare the
outbound request as well (see `routers/speech.contract.ts`). For uploads use `formWithFile` from
`util/fixtures.ts`. Use `await servers.pair.sameData()` between requests if the second could undo the first.

For a refactor, run the cases before and after the change. Deliberately break a response or a side effect,
check that the failure points to the mistake, then undo it. A unit test can serve an isolated Hono router
with `listen(router, prefix)` from `tests/util/listen.ts`.

For a deliberate schema refusal, pass `schemaIssue: 'body.handle (expected string)'` to `visitor.same`
with the reference status. The helper checks the exact 400 JSON and headers and returns the reference answer.
For a generated probe, add a line like `in POST /api/users/login empty body.handle (expected string)` to
`routes-schema-issues.txt` (`out` for signed out). The route answer files pin the original statuses.
Check any reference-only write or outbound request, verify the candidate did neither and restore shared state
before the next comparison. For a provider call use `pair.expectReferenceOutbound('GET https://...')`
after comparing earlier traffic. Leave valid variations and extra fields on the ordinary comparison path.

## Writing a test

```ts
import { describe, test } from 'vitest';
import { GOLDEN } from '../util/fixtures.ts';
import { usePair } from '../util/pair.ts';

describe('quick replies', () => {
  const servers = usePair({ userTemplate: GOLDEN });

  test('saving a set', async () => {
    const visitor = await servers.open();
    await visitor.same({ path: '/api/quick-replies/save', json: { name: 'Greetings', qrList: [] } }, 200);
  });
});
```

- `usePair(options)` starts the two servers for the tests of the file. Options: `userTemplate` (a user data folder to
  start from; a new install without it), `config` (values of `config.yaml`), `args` (command-line arguments).
- `servers.open()` gives a visitor that has asked both servers for a CSRF token, as the app does. `servers.visitor()`
  gives one without a session.
- `visitor.same(request, status)` sends the request to both and fails unless they answer the same. Give the status
  you expect: without it, a test whose request is refused early on both servers passes for the wrong reason. It
  returns what was answered, to use in the next request.
- When a request must hold something that only one server knows, such as a code it printed, give a function of the
  server in place of the request.
- When a body differs from one run to the next in a way that is not a time or a token, such as an archive, give
  `describeBody` in the request to say what to compare of it.

A request that stops a server is an answer like any other (`crashed`): the server is started again and the test goes
on.

## Requests to other machines

Each server is started with `util/outbound-preload.ts`, which sends every HTTP request it makes (`node-fetch`,
`http`, `https`, `fetch`) to a mock in the test process, one for each server, and refuses any other new connection
of a socket, including HTTP/2 connections. So no request of the server leaves the machine.
What the preload does not see can still leave: a DNS lookup, which the server makes for a host name in its whitelist,
UDP, and a program that is not Node, such as the `git` that the server asks for its version.

Until a test says otherwise, the mock answers 404. A test plays the provider with `servers.pair.answerOutbound`:

```ts
servers.pair.answerOutbound((request, response) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content: 'Hello' } }] }));
});
await visitor.same({ path: '/api/backends/chat-completions/generate', json: { ... } }, 200);
const [asked] = await servers.pair.sameOutbound(); // what the candidate asked, once it is what the reference asked
```

`outbound.contract.ts` shows the rest: an answer sent part by part that waits for the visitor (`mock.released`,
`onData`), and a visitor who leaves before the end (`leave`).

## Differences that were decided

`accepted-differences.ts` lists the differences between the reference and the working tree that are wanted, each
with its reason and the routes it is for. A fix of the server adds an entry there in the same change, and what a user
or a host can notice goes in `.github/INCOMPATIBILITIES.md` too.

Never change `reference.json` to make a test pass. It moves only when the differences in the list are all meant: the
list is then emptied, and the next changes are compared with the server as it is after them.

The commit it names must stay on `release`, since the suite fetches it by its hash. Pull requests are merged by
squashing them, and the commits of their branches are not on `release`: name the commit that a merge made, in a
pull request that comes after it.

## Every route

`routes.contract.ts` sends each route of `routes.txt` under `/api/` a few requests that need no knowledge of the
route: an empty body, a body where every name the routes read is a text, a number, then an address, and an empty
body without the CSRF token. A second pair of servers, with accounts on, gets an empty body from a visitor who has
not signed in. This says that each route is there, is guarded the same and refuses or accepts the same, and, for routes that reach a
provider, what they ask of it. It does not replace cases written for a router: most routes need a body
that makes sense to do their work.

`routes-answers.txt` and `routes-answers-signed-out.txt` hold the status of each of these requests, and `asked` with
the number of requests it made the route send to other machines. The suite fails when the candidate answers otherwise, so
that a change on purpose shows in the diff of these files: `npx vitest run -u --config vitest.contract.config.ts routes`
writes them.

## The list of routes

`routes.txt` lists every route with the middleware before it, and `tests/unit/route-manifest.test.ts` compares it with
the routes registered on the running Hono app. The manifest includes the implicit HEAD for each GET. The
OPTIONS responses derived from the methods at a mount are checked over HTTP with CORS disabled. The suite reads
the actual mount prefixes with `node tests/contract/print-routes.ts --hono-mounts` to scope the API differences.
After an intentional change to a route or its middleware, run `node tests/contract/print-routes.ts --write`.

For a new route such as `POST /api/chats/patch`, keep the reference's 404 in the answer list. List the
new route's validation errors in `routes-schema-issues.txt` so each probe also checks the candidate's exact
400 response. Test valid requests separately. The chat revision header is opt-in and covered by
`routers/chats.contract.ts` and `accepted-differences.ts`.

For an intentional removal, drop the route from both answer lists too. While the reference still serves it, use
`visitor.send` with a harmless request to assert the old status and the new 404 separately. Compare the candidate
response with a nonexistent sibling route where possible. See `routers/translate.contract.ts`. This keeps the
exception local to that request. Retire the comparison when the reference moves past the removal.
