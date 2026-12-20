/**
 * The npm libraries bundled into /lib.js (public/lib.js, built by src/lib-bundle.ts), as the browser code receives
 * them. A bundler or dependency change can break a library without breaking the import: a default export that
 * arrives as `{ default: ... }`, a CommonJS module that loses part of its exports, a dynamic require that is no
 * longer followed. So each test calls the library, not only imports it.
 */
import { test, expect } from './fixtures.js';

test.describe('/lib.js', () => {
    test('exports every library with the type the browser code expects', async ({ page }) => {
        const shapes = await page.evaluate(async () => {
            const lib = await import('/lib.js');
            return {
                types: Object.fromEntries(Object.keys(lib).map((name) => [name, typeof lib[name]])),
                defaultMatchesNamed: Object.keys(lib.default).every((name) => lib.default[name] === lib[name]),
                defaultNames: Object.keys(lib.default).sort(),
            };
        });

        expect(shapes.types).toEqual({
            Bowser: 'function',
            DOMPurify: 'function',
            DiffMatchPatch: 'function',
            Fuse: 'function',
            Handlebars: 'object',
            Popper: 'object',
            Readability: 'function',
            SVGInject: 'function',
            chalk: 'function',
            chevrotain: 'object',
            css: 'object',
            default: 'object',
            droll: 'object',
            estimateTokenCount: 'function',
            gzip: 'function',
            gzipSync: 'function',
            hljs: 'object',
            initLibraryShims: 'function',
            isProbablyReaderable: 'function',
            localforage: 'object',
            lodash: 'function',
            moment: 'function',
            morphdom: 'function',
            seedrandom: 'function',
            sha256: 'function',
            showdown: 'object',
            sliceByTokens: 'function',
            slideToggle: 'function',
            yaml: 'object',
        });
        expect(shapes.defaultMatchesNamed).toBe(true);
        expect(shapes.defaultNames).toEqual(
            Object.keys(shapes.types)
                .filter((name) => !['default', 'initLibraryShims'].includes(name))
                .sort(),
        );
    });

    test('puts the libraries on window that it always has', async ({ page }) => {
        const shims = await page.evaluate(async () => {
            const lib = await import('/lib.js');
            /** @type {Record<string, string>} */
            const expected = {
                Fuse: 'Fuse',
                DOMPurify: 'DOMPurify',
                hljs: 'hljs',
                localforage: 'localforage',
                Handlebars: 'Handlebars',
                diff_match_patch: 'DiffMatchPatch',
                SVGInject: 'SVGInject',
                showdown: 'showdown',
                moment: 'moment',
                Popper: 'Popper',
                droll: 'droll',
            };
            return Object.entries(expected)
                .filter(([global, name]) => window[global] !== lib[name])
                .map(([global]) => global);
        });

        expect(shims, 'globals that are not the library exported under that name').toEqual([]);
    });

    test('text libraries work', async ({ page }) => {
        const results = await page.evaluate(async () => {
            const lib = await import('/lib.js');
            const { lodash, Fuse, DOMPurify, hljs, Handlebars, css, showdown, yaml, chevrotain } = lib;

            const fuse = new Fuse([{ name: 'apple' }, { name: 'banana' }, { name: 'cherry' }], { keys: ['name'] });

            const Num = chevrotain.createToken({ name: 'Num', pattern: /\d+/ });
            const Space = chevrotain.createToken({ name: 'Space', pattern: /\s+/, group: chevrotain.Lexer.SKIPPED });
            const lexer = new chevrotain.Lexer([Space, Num]);

            return {
                lodash: [lodash.chunk([1, 2, 3, 4, 5], 2), lodash.get({ a: { b: [10, 20] } }, 'a.b[1]')],
                fuse: fuse.search('banan').map((result) => result.item.name),
                dompurify: DOMPurify.sanitize('<img src="x" onerror="alert(1)"><b>ok</b><script>alert(1)</script>'),
                hljs: hljs.highlight('const a = 1;', { language: 'javascript' }).value,
                hljsHasManyLanguages: hljs.listLanguages().length > 150,
                handlebars: Handlebars.compile('{{#each items}}{{this}},{{/each}} {{name}}')({
                    items: [1, 2],
                    name: '<b>',
                }),
                css: css.stringify(css.parse('a { color: red; } @media (width > 10px) { b { margin: 0 } }')),
                showdown: new showdown.Converter().makeHtml('# Title\n\n**bold** and _em_'),
                yaml: [yaml.parse('a: 1\nb: [x, y]\n'), yaml.stringify({ list: [1, 'two'], nested: { key: true } })],
                chevrotain: lexer.tokenize('1 22 333').tokens.map((token) => token.image),
            };
        });

        expect(results).toEqual({
            lodash: [[[1, 2], [3, 4], [5]], 20],
            fuse: ['banana'],
            dompurify: '<img src="x"><b>ok</b>',
            hljs: '<span class="hljs-keyword">const</span> a = <span class="hljs-number">1</span>;',
            hljsHasManyLanguages: true,
            handlebars: '1,2, &lt;b&gt;',
            css: 'a {\n  color: red;\n}\n\n@media (width > 10px) {\n  b {\n    margin: 0;\n  }\n}',
            showdown: '<h1 id="title">Title</h1>\n<p><strong>bold</strong> and <em>em</em></p>',
            yaml: [{ a: 1, b: ['x', 'y'] }, 'list:\n  - 1\n  - two\nnested:\n  key: true\n'],
            chevrotain: ['1', '22', '333'],
        });
    });

    test('moment formats dates in every locale', async ({ page }) => {
        const results = await page.evaluate(async () => {
            const { moment } = await import('/lib.js');
            const date = moment.utc('2024-03-05T10:00:00Z');
            return {
                en: date.format('dddd D MMMM YYYY'),
                // The locale names the app passes: navigator.language in lower case (see getCurrentLocale).
                fr: date.clone().locale('fr-fr').format('dddd D MMMM YYYY'),
                de: date.clone().locale('de-de').format('LL'),
                zh: date.clone().locale('zh-cn').format('LL'),
                ja: moment.duration(3_600_000).locale('ja-jp').humanize(),
                // Loading the locales does not change the global one.
                global: moment.locale(),
            };
        });

        expect(results).toEqual({
            en: 'Tuesday 5 March 2024',
            fr: 'mardi 5 mars 2024',
            de: '5. März 2024',
            zh: '2024年3月5日',
            ja: '1時間',
            global: 'en',
        });
    });

    test('utility libraries work', async ({ page }) => {
        const results = await page.evaluate(async () => {
            const lib = await import('/lib.js');
            const { Bowser, DiffMatchPatch, seedrandom, droll, gzipSync, gzip, sha256, chalk } = lib;

            const chrome =
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
            const parsed = Bowser.parse(chrome);

            const rng = seedrandom('hello.');
            const roll = droll.roll('3d1');
            if (!roll) {
                throw new Error('droll could not roll 3d1');
            }

            const input = new TextEncoder().encode('hello hello hello');
            /** @param {Uint8Array} data */
            const gunzip = async (data) =>
                new TextDecoder().decode(
                    await new Response(
                        new Blob([/** @type {BlobPart} */ (data)])
                            .stream()
                            .pipeThrough(new DecompressionStream('gzip')),
                    ).arrayBuffer(),
                );
            /** @type {Uint8Array} */
            const asyncCompressed = await new Promise((resolve, reject) =>
                gzip(input, (error, data) => (error ? reject(error) : resolve(data))),
            );

            return {
                bowser: [parsed.browser.name, parsed.browser.version, parsed.os.name],
                diff: new DiffMatchPatch().diff_main('abc', 'abd').map((diff) => [diff[0], diff[1]]),
                seedrandom: [rng(), rng()],
                droll: [roll.total, roll.rolls, droll.validate('2d6'), droll.validate('two dice')],
                gzipSync: await gunzip(gzipSync(input)),
                gzip: await gunzip(asyncCompressed),
                sha256: [sha256('abc'), sha256.array('abc').length],
                chalk: chalk.red('x'),
            };
        });

        expect(results).toEqual({
            bowser: ['Chrome', '120.0.0.0', 'Windows'],
            diff: [
                [0, 'ab'],
                [-1, 'c'],
                [1, 'd'],
            ],
            seedrandom: [0.9282578795792454, 0.3752569768646784],
            droll: [3, [1, 1, 1], true, false],
            gzipSync: 'hello hello hello',
            gzip: 'hello hello hello',
            sha256: ['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 32],
            chalk: '\u001b[31mx\u001b[39m',
        });
    });

    test('DOM libraries work', async ({ page }) => {
        const results = await page.evaluate(async () => {
            const lib = await import('/lib.js');
            const { morphdom, Popper, SVGInject, slideToggle, Readability, isProbablyReaderable, localforage } = lib;

            const container = document.createElement('div');
            document.body.append(container);
            try {
                const target = document.createElement('div');
                target.innerHTML = '<span id="kept">old</span>';
                const span = target.firstElementChild;
                morphdom(target, '<div><span id="kept">new</span></div>');

                const reference = document.createElement('button');
                const tooltip = document.createElement('div');
                tooltip.textContent = 'tip';
                container.append(reference, tooltip);
                const popper = Popper.createPopper(reference, tooltip, { placement: 'top' });
                const popperState = await popper.update();
                popper.destroy();

                const image = document.createElement('img');
                image.src = '/img/No-Image-Placeholder.svg';
                container.append(image);
                await SVGInject(image);

                const panel = document.createElement('div');
                panel.textContent = 'panel';
                container.append(panel);
                await new Promise((resolve) => slideToggle(panel, { miliseconds: 1, onAnimationEnd: resolve }));

                const paragraph =
                    'This is a long paragraph of an article, written so that it is worth reading. '.repeat(8);
                const html = `<html><head><title>An article</title></head><body><article><h1>An article</h1><p>${paragraph}</p><p>${paragraph}</p></article></body></html>`;
                const article = new Readability(new DOMParser().parseFromString(html, 'text/html')).parse();

                const store = localforage.createInstance({ name: 'lib-bundle-test' });
                await store.setItem('key', { value: [1, 2] });
                const stored = await store.getItem('key');
                const driver = store.driver();
                await localforage.dropInstance({ name: 'lib-bundle-test' });

                return {
                    morphdom: [target.firstElementChild === span, target.textContent],
                    popper: popperState.placement,
                    svgInject: [container.querySelector('img') === null, container.querySelector('svg') !== null],
                    slideToggle: panel.getAttribute('data-slide-toggle'),
                    readability: [
                        isProbablyReaderable(new DOMParser().parseFromString(html, 'text/html')),
                        article?.title,
                        article?.textContent.includes('worth reading'),
                    ],
                    localforage: [stored, driver],
                };
            } finally {
                container.remove();
            }
        });

        expect(results).toEqual({
            morphdom: [true, 'new'],
            popper: 'top',
            svgInject: [true, true],
            slideToggle: 'hidden',
            readability: [true, 'An article', true],
            localforage: [{ value: [1, 2] }, 'asyncStorage'],
        });
    });
});
