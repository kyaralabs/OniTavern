# In-page tests

Unit tests of browser modules (the macro engine, its lexer, parser, registry and env builder, the legacy `MacrosParser`, the message formatter), in the `in-page` Playwright project. Each test runs code in the page with `page.evaluate`, imports a module with `import('/scripts/...')`, and checks what comes back. The modules import `script.js`, so they need the whole app loaded.

Import `test` and `expect` from `./fixtures.js`.

## One app load per worker

Loading the app takes more than a second, which used to be most of each test's time. Now each Playwright worker loads it once, in a worker-scoped `appPage`, and the `page` fixture hands that page to every test of the worker. For this to stay sound, `fixtures.js` installs a harness in the page right after the app loads:

- **Before and after each test**, it puts back what tests change and what can be put back from outside: the data in `power_user`, `extension_settings` (global variables) and `chat_metadata` (local variables), at every depth and into the same objects; the `console` methods; macros added to the macro registry; pre- and post-processors added to the macro engine. After the test, the fixture also removes the event listeners that the test added on the page, such as `page.on('console')`.
- **After each test**, it checks what cannot be put back: a macro of the app that was replaced or removed; hooks added to the `MessageFormatter` singleton and providers added to the `MacroEnvBuilder` singleton, which have no remove method; macros added to the legacy `MacrosParser`; the `name1`, `name2`, `this_chid` and `selected_group` bindings. Any of these fails the test, with a message that names what leaked.
- **After a failed or leaking test**, Playwright replaces the worker, so the next test gets a new server and a new app load.

To test the registration mechanics of a singleton without a remove method, use a new instance of its class: `new MessageFormatter.constructor()`, `new MacroEnvBuilder.constructor()`.

Values must not depend on the order of the tests, the time or chance: use fixed names for variables and macros. The state above is put back, so the next test does not see them.

## Fresh page per test

```sh
E2E_FRESH_PAGE=1 npx playwright test --project in-page
```

Gives each test its own page and its own app load, on the user data the server started with, as before. A test that passes both ways does not depend on what ran before it. The leak check runs in this mode too.
