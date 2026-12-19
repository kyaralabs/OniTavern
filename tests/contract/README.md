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
npx vitest run --config vitest.contract.config.js shell # the files whose name matches
```

The first run makes the checkout of the reference commit and installs its dependencies. `git` fetches the commit if
the clone does not hold it.

Until the reference includes the removal of Chat Translation, MovingUI, speech recognition and tokenizers, `util/reference.js` removes only the exact retired
blocks from the pinned `default/config.yaml`, `default/content/index.json`, `default/content/settings.json` and the default OpenAI preset before installation is marked
complete. Other defaults and existing user data still compare in full. The reference uses the same esbuild logical assignment transform for tokenx, resolved from the working tree. On every run it gives both static file
handlers the same `public/lib.js`, `public/index.html`, `public/script.js` and `public/locales/fr-fr.json` from the working tree. This tests how the
servers deliver the files, including their bytes and cache headers, independently of edits to the UI.

## What is compared

- The status and its text, every header, and the body: JSON as a value, anything else by its text or its bytes. A
  picture that the server encodes can be compared by its pixels and its properties instead (`describePicture`).
- Cookies with their attributes. The session cookie is read, so that what it holds is compared too.
- The data folder of each server, after every test, with `tests/util/data-state.js`.
- The requests each server made to other machines, after every test: see below.

What differs between two servers without being a difference of behaviour is replaced by a placeholder on both sides
before the comparison: dates, the folders and the port of each server, random tokens, signatures. `util/describe.js`
holds these rules. Add one only for a value that is random or a time, never to make a test pass.

The requests are sent with `node:http`, not `fetch`: `fetch` follows redirects, decompresses bodies and answers a
conditional request from its cache, which would hide what the server sent.

## Porting one router to Hono

1. Branch from `origin/release`. Add `tests/contract/routers/<name>.contract.js` while the router still uses
   Express. Run `npx vitest run --config vitest.contract.config.js routers/<name>.contract.js`. Cover each route's
   success and refusal, including the status and the result that proves the handler did its work.
2. Follow `routers/speech.contract.js` for providers. Pass `provider` from `../util/outbound.js` a table of replies
   for success, upstream errors and malformed data. Use `servers.pair.answerOutbound(provider(table))` and inspect
   what the provider received with `await servers.pair.sameOutbound()`. For changing request IDs or timestamps
   pass a function to `sameOutbound` that replaces only those values on both sides. The mock covers HTTP/1.
   For uploads use `formWithFile` from
   `../util/fixtures.js`. Check file changes with `await servers.pair.sameData()` before another request can undo them.
3. In the endpoint file, replace `express.Router()` with `createRouter()` from `src/routing.js`. Keep the same
   export, paths and middleware order. Read the request with `getBody(c)`, `getQuery(c)`, `getUser(c)` and
   `getUpload(c)`. Return `send(c, value, status)`, `sendJson(c, value, status)` or `sendStatus(c, status)` to
   match the old response. A number passed to `send` is a status. Use `sendJson` for a JSON number.
   For bytes use `c.body` with the original content type. Startup mounts the router automatically.
   If a unit test mounts the router on its own Express app, use `mount(router)` from `src/routing.js` there
   (see `tests/unit/search-visit.test.js`). The suite reads the Hono mounts with
   `node tests/contract/print-routes.js --hono-mounts`.
4. Run the same cases again. Deliberately break a response and a side effect, one at a time, and verify each
   failure points to the mistake. Try changing a status or content type, dropping a provider field or skipping
   upload cleanup. Undo the mistakes. Run `npm run test:contract`, `npm run test:unit` (includes the route manifest),
   `npm run typecheck`, `npm run lint` and `npm run format:check`. Include the proof in the PR against `release`.

Leave startup, the bridge, `util/`, `accepted-differences.js`, `reference.json`, the route and answer lists, and
other routers to their owners. The public, private and admin user routers share `/api/users`. The migration owner
will move them together because the Hono exceptions apply to the whole mount. If you need a helper or see a
difference, send the reviewer the request and both responses. Fixes that change behaviour go in separate PRs.

## Writing a test

```js
import { describe, test } from 'vitest';
import { GOLDEN } from '../util/fixtures.js';
import { usePair } from '../util/pair.js';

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

Each server is started with `util/outbound-preload.js`, which sends every HTTP request it makes (`node-fetch`,
`http`, `https`, `fetch`) to a mock in the test process, one for each server, and refuses any other new connection
of a socket, including HTTP/2 connections. So no request of the server leaves the machine.
What the preload does not see can still leave: a DNS lookup, which the server makes for a host name in its whitelist,
UDP, and a program that is not Node, such as the `git` that the server asks for its version.

Until a test says otherwise, the mock answers 404. A test plays the provider with `servers.pair.answerOutbound`:

```js
servers.pair.answerOutbound((request, response) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content: 'Hello' } }] }));
});
await visitor.same({ path: '/api/backends/chat-completions/generate', json: { ... } }, 200);
const [asked] = await servers.pair.sameOutbound(); // what the candidate asked, once it is what the reference asked
```

`outbound.contract.js` shows the rest: an answer sent part by part that waits for the visitor (`mock.released`,
`onData`), and a visitor who leaves before the end (`leave`).

## Differences that were decided

`accepted-differences.js` lists the differences between the reference and the working tree that are wanted, each
with its reason and the routes it is for. A fix of the server adds an entry there in the same change, and what a user
or a host can notice goes in `.github/INCOMPATIBILITIES.md` too.

Never change `reference.json` to make a test pass. It moves only when the differences in the list are all meant: the
list is then emptied, and the next changes are compared with the server as it is after them.

The commit it names must stay on `release`, since the suite fetches it by its hash. Pull requests are merged by
squashing them, and the commits of their branches are not on `release`: name the commit that a merge made, in a
pull request that comes after it.

## Every route

`routes.contract.js` sends each route of `routes.txt` under `/api/` a few requests that need no knowledge of the
route: an empty body, a body where every name the routes read is a text, a number, then an address, and an empty
body without the CSRF token. A second pair of servers, with accounts on, gets an empty body from a visitor who has
not signed in. This says that each route is there, is guarded the same and refuses or accepts the same, and, for routes that reach a
provider, what they ask of it. It does not replace cases written for a router: most routes need a body
that makes sense to do their work.

`routes-answers.txt` and `routes-answers-signed-out.txt` hold the status of each of these requests, and `asked` with
the number of requests it made the route send to other machines. The suite fails when the candidate answers otherwise, so
that a change on purpose shows in the diff of these files: `npx vitest run -u --config vitest.contract.config.js routes`
writes them.

A route that puts a random value in what it answers or asks, such as a seed, is in the `RANDOM` list of the file
with the pattern of that value, and the requests that give the value themselves, for which nothing is replaced.

## The list of routes

`routes.txt` lists every route with the middleware before it, and `tests/unit/route-manifest.test.js` compares it with
the app the server builds. After a change that adds, removes or guards a route on purpose:
`node tests/contract/print-routes.js --write`.

For an intentional removal, drop the route from both answer lists too. While the reference still serves it, use
`visitor.send` with a harmless request to assert the old status and the new 404 separately. Compare the candidate
response with a nonexistent sibling route where possible. See `routers/translate.contract.js`. This keeps the
exception local to that request. Retire the comparison when the reference moves past the removal.
